        const container = document.getElementById('game-container');
        const bgLayer = document.getElementById('bg-layer');
        const scoreEl = document.getElementById('score');
        const centerUI = document.getElementById('center-ui');
        const centerTitleEl = document.getElementById('center-title');
        const centerMsg = document.getElementById('center-msg');
        const pressedKeyEl = document.getElementById('pressed-key-display');
        const statusMsgEl = document.getElementById('status-msg');
        const configWarningEl = document.getElementById('config-warning');
        const judgmentEl = document.getElementById('judgment');

        let score = 0;
        let gameState = 'idle'; // 'idle' | 'playing' | 'ended'
        let gameStartTime = 0;
        let gameSessionId = 0;
        let animFrameId = null;
        let judgmentTimeout = null;
        let pressedKeyTimeout = null;
        let songMasterGain = null;
        let currentSourceNode = null;
        let activeCircles = [];
        let chartNotes = [];

        let currentConfig = {
            background: '',
            song: 'twinkle',
            audio: '',
            mode: 'song'
        };
        let loadedSongData = null; // { bpm, stepTime, totalTime, chart }
        let loadedAudioBuffer = null;
        let isAudioLoaded = false;
        let audioWarningText = '';

        // 練習模式專用變數
        let practiceKeys = [];
        let practiceTarget = null;
        let practiceKey = '';
        let practiceStartTime = 0;
        let practiceGen = 0;
        let practiceAnimFrame = null;

        // 照譜等待模式專用變數
        let waitNotes = [];
        let waitIndex = 0;
        let waitTarget = null;

        const shrinkDuration = 1.2; // 1.2s
        const innerRadius = 30; // 半徑
        const outerStartRadius = 90; // 180/2

        // 音頻設定
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const keyMap = "1234567890abcdefghijklmnopqrstuvwxyz".split("");
        const baseFreq = 261.63; // C4
        const freqMap = {};

        keyMap.forEach((key, index) => {
            // 半音階計算: freq = base * 2^(n/12)
            freqMap[key] = baseFreq * Math.pow(2, index / 12);
        });

        function playSynth(freq, startTime, duration = 0.3, volume = 0.2, destination = audioCtx.destination) {
            if (!freq) return;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, startTime);

            gain.gain.setValueAtTime(volume, startTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

            osc.connect(gain);
            gain.connect(destination);

            osc.start(startTime);
            osc.stop(startTime + duration + 0.05);
        }

        function playNote(key) {
            const freq = freqMap[key];
            if (!freq) return;
            playSynth(freq, audioCtx.currentTime, 0.25, 0.25, audioCtx.destination);
        }

        function playSongNote(key, when) {
            const freq = freqMap[key];
            if (!freq || !songMasterGain) return;
            playSynth(freq, when, 0.35, 0.2, songMasterGain);
        }

        function showJudgment(text) {
            judgmentEl.textContent = text;
            judgmentEl.style.opacity = '1';
            if (judgmentTimeout) clearTimeout(judgmentTimeout);
            judgmentTimeout = setTimeout(() => {
                judgmentEl.style.opacity = '0';
            }, 300);
        }

        function showPressedKey(key) {
            if (!pressedKeyEl) return;
            pressedKeyEl.textContent = key.toUpperCase();
            pressedKeyEl.style.opacity = '1';
            if (pressedKeyTimeout) clearTimeout(pressedKeyTimeout);
            pressedKeyTimeout = setTimeout(() => {
                pressedKeyEl.style.opacity = '0';
            }, 300);
        }

        // 嘗試載入圖片
        async function tryLoadImage(name) {
            const extensions = ['png', 'jpg', 'webp', 'jpeg'];
            for (const ext of extensions) {
                const url = `bg/${name}.${ext}`;
                const loaded = await new Promise((resolve) => {
                    const img = new Image();
                    img.onload = () => resolve(true);
                    img.onerror = () => resolve(false);
                    img.src = url;
                });
                if (loaded) {
                    bgLayer.style.backgroundImage = `url("${url}")`;
                    return true;
                }
            }
            return false;
        }

        // 解析 YAML 譜面
        function parseYamlChart(yamlContent) {
            if (!window.jsyaml || typeof window.jsyaml.load !== 'function') {
                throw new Error('js-yaml 未載入');
            }
            const data = window.jsyaml.load(yamlContent);
            if (!data || typeof data !== 'object') {
                throw new Error('YAML 格式錯誤');
            }

            // 速度 或 bpm (預設 100)
            let bpm = 100;
            if (typeof data['速度'] === 'number') bpm = data['速度'];
            else if (typeof data['bpm'] === 'number') bpm = data['bpm'];
            else if (typeof data['BPM'] === 'number') bpm = data['BPM'];
            else if (data['速度'] && !isNaN(Number(data['速度']))) bpm = Number(data['速度']);
            else if (data['bpm'] && !isNaN(Number(data['bpm']))) bpm = Number(data['bpm']);
            if (bpm <= 0) bpm = 100;

            const stepTime = 60 / bpm;

            // 譜 或 notes
            const rawNotes = data['譜'] || data['notes'] || data['Notes'] || [];
            const lines = Array.isArray(rawNotes) ? rawNotes : [rawNotes];

            const tokens = [];
            lines.forEach(line => {
                if (line === null || line === undefined) return;
                const lineStr = String(line).trim();
                if (!lineStr) return;
                const parts = lineStr.split(/\s+/);
                parts.forEach(p => {
                    if (p) tokens.push(p);
                });
            });

            if (tokens.length === 0) {
                throw new Error('譜面為空');
            }

            const chart = [];
            tokens.forEach((token, index) => {
                const targetTime = 1.2 + index * stepTime;
                const spawnTime = targetTime - 1.2;
                const key = token.toLowerCase();

                // 單獨一個 - 或不在 keyMap 中視為休止符 (不出圓、不發聲)
                if (token === '-' || !keyMap.includes(key)) {
                    return;
                }

                chart.push({
                    id: chart.length,
                    targetTime: targetTime,
                    spawnTime: spawnTime,
                    key: key,
                    spawned: false
                });
            });

            return {
                bpm,
                stepTime,
                totalTime: 1.2 + tokens.length * stepTime,
                chart
            };
        }

        const builtinYamlFallback = {
            twinkle: `速度: 100\n譜:\n  - 1 1 8 8 0 0 8\n  - 6 6 5 5 3 3 1\n  - 8 8 6 6 5 5 3\n  - 1`,
            tigers: `速度: 100\n譜:\n  - 1 3 5 1\n  - 1 3 5 1\n  - 5 6 8\n  - 5 6 8\n  - 8 0 8 6 5 1\n  - 8 0 8 6 5 1\n  - 1 8 1\n  - 1 8 1`,
            birthday: `速度: 100\n譜:\n  - 1 1 3 1 6 5\n  - 1 1 3 1 8 6\n  - 1 1 c 0 6 5 3\n  - 0 0 8 6 8 6`
        };

        // 初始化遊戲設定、背景、歌曲 YAML 與音檔
        async function initGame() {
            let configLoaded = false;
            try {
                const response = await fetch('config.json');
                if (response.ok) {
                    const config = await response.json();
                    if (config && typeof config === 'object') {
                        if (typeof config.background === 'string') currentConfig.background = config.background.trim();
                        if (typeof config.song === 'string') currentConfig.song = config.song.trim();
                        if (typeof config.audio === 'string') currentConfig.audio = config.audio.trim();
                        
                        const validModes = ['song', 'free', 'practice', 'wait'];
                        if (typeof config.mode === 'string' && validModes.includes(config.mode.trim().toLowerCase())) {
                            currentConfig.mode = config.mode.trim().toLowerCase();
                        } else {
                            currentConfig.mode = 'song';
                        }
                        configLoaded = true;
                    }
                }
            } catch (e) {
                // fetch config.json 失敗 (例如雙擊 file://)
            }

            // 處理背景
            if (currentConfig.background) {
                await tryLoadImage(currentConfig.background);
            } else if (!configLoaded) {
                const candidateNames = ['bg', 'night', 'room', 'background', 'wallpaper', 'image'];
                for (const name of candidateNames) {
                    if (await tryLoadImage(name)) break;
                }
                if (configWarningEl) {
                    configWarningEl.style.display = 'block';
                }
            }

            // 讀取歌曲 YAML
            const songName = currentConfig.song || 'twinkle';
            try {
                const yamlRes = await fetch(`songs/${songName}.yaml`);
                if (!yamlRes.ok) {
                    throw new Error(`找不到這首歌：${songName}.yaml`);
                }
                const yamlText = await yamlRes.text();
                loadedSongData = parseYamlChart(yamlText);
            } catch (err) {
                console.warn(err);
                if (!configLoaded && builtinYamlFallback[songName]) {
                    try {
                        loadedSongData = parseYamlChart(builtinYamlFallback[songName]);
                    } catch (e) {
                        console.error(e);
                    }
                }
                
                if (!loadedSongData && (currentConfig.mode === 'song' || currentConfig.mode === 'wait')) {
                    if (statusMsgEl) {
                        statusMsgEl.textContent = `找不到這首歌：${songName}.yaml`;
                        statusMsgEl.style.display = 'block';
                    }
                    centerMsg.textContent = '無法載入歌曲';
                    return;
                }
            }

            // 提取練習模式的候選按鍵
            if (loadedSongData && loadedSongData.chart && loadedSongData.chart.length > 0) {
                practiceKeys = Array.from(new Set(loadedSongData.chart.map(n => n.key)));
            }
            if (practiceKeys.length === 0) {
                practiceKeys = ['1', '3', '5', '6', '8', '0'];
            }

        let audioElement = null;

        async function loadAudioFile(filename) {
            if (!filename) return false;
            
            const raw = filename.trim();
            const candidates = Array.from(new Set([
                raw,
                encodeURI(raw),
                raw.replace(/\s+\.mp3$/i, '.mp3'),
                raw.replace(/\.mp3$/i, ' .mp3'),
                encodeURI(raw.replace(/\s+\.mp3$/i, '.mp3')),
                encodeURI(raw.replace(/\.mp3$/i, ' .mp3'))
            ]));

            // 1. 嘗試用 fetch + decodeAudioData 載入
            for (const c of candidates) {
                try {
                    const audioRes = await fetch(`audio/${c}`);
                    if (audioRes.ok) {
                        const arrayBuf = await audioRes.arrayBuffer();
                        loadedAudioBuffer = await audioCtx.decodeAudioData(arrayBuf);
                        isAudioLoaded = true;
                        return true;
                    }
                } catch (e) {
                    // 繼續嘗試
                }
            }

            // 2. 若在 file:// 或 fetch 被阻擋，嘗試使用 HTMLAudioElement 載入
            for (const c of candidates) {
                try {
                    const canLoad = await new Promise((resolve) => {
                        const audio = new Audio();
                        audio.oncanplaythrough = () => resolve(audio);
                        audio.onerror = () => resolve(null);
                        audio.src = `audio/${c}`;
                    });
                    if (canLoad) {
                        audioElement = canLoad;
                        isAudioLoaded = true;
                        return true;
                    }
                } catch (e) {
                    // 繼續嘗試
                }
            }

            return false;
        }

        // 讀取 audio 音檔 (若有設定)
        if (currentConfig.audio) {
            const success = await loadAudioFile(currentConfig.audio);
            if (!success) {
                isAudioLoaded = false;
                audioWarningText = currentConfig.mode === 'free' ? '找不到音檔' : '找不到音檔，改用電子音';
                if (statusMsgEl) {
                    statusMsgEl.textContent = audioWarningText;
                    statusMsgEl.style.display = 'block';
                }
            }
        }

            // 根據模式設定 UI 與初始行為
            if (currentConfig.mode === 'free') {
                scoreEl.style.display = 'none';
                centerTitleEl.textContent = '';
                centerMsg.textContent = '自由彈';
            } else if (currentConfig.mode === 'practice') {
                scoreEl.style.display = 'block';
                score = 0;
                scoreEl.textContent = 'Score: 0';
                centerTitleEl.textContent = '';
                centerMsg.textContent = '練習';
                spawnPracticeTarget();
            } else if (currentConfig.mode === 'wait') {
                scoreEl.style.display = 'none';
                centerTitleEl.textContent = '';
                
                // 提取照譜等待的音符序列 (已在 parseYamlChart 過濾休止符)
                if (loadedSongData && loadedSongData.chart && loadedSongData.chart.length > 0) {
                    waitNotes = loadedSongData.chart.map(n => n.key);
                } else {
                    waitNotes = ['1', '1', '8', '8', '0', '0', '8', '6', '6', '5', '5', '3', '3', '1'];
                }
                waitIndex = 0;
                spawnWaitTarget();
            } else {
                // mode === 'song'
                scoreEl.style.display = 'block';
                score = 0;
                scoreEl.textContent = 'Score: 0';
                centerTitleEl.textContent = '';
                centerMsg.textContent = '按空白鍵開始';
            }
        }

        // 照譜等待模式：生成當前音符的圓
        function spawnWaitTarget() {
            if (currentConfig.mode !== 'wait') return;

            if (waitTarget && waitTarget.parentNode) {
                waitTarget.remove();
                waitTarget = null;
            }

            if (waitIndex >= waitNotes.length) {
                centerMsg.textContent = '這首按完了，重整或改 song 再來';
                return;
            }

            const currentKey = waitNotes[waitIndex];
            centerMsg.textContent = `等你按 (${currentKey.toUpperCase()})`;

            const x = Math.random() * (window.innerWidth - 160) + 80;
            const y = Math.random() * (window.innerHeight - 160) + 80;

            const targetDiv = document.createElement('div');
            targetDiv.className = 'target-circle';
            targetDiv.style.left = x + 'px';
            targetDiv.style.top = y + 'px';

            const inner = document.createElement('div');
            inner.className = 'inner-circle';
            inner.textContent = currentKey.toUpperCase();

            const outer = document.createElement('div');
            outer.className = 'outer-ring';
            outer.style.width = (innerRadius * 2 + 16) + 'px';
            outer.style.height = (innerRadius * 2 + 16) + 'px';
            outer.style.opacity = '0.5';

            targetDiv.appendChild(inner);
            targetDiv.appendChild(outer);
            container.appendChild(targetDiv);

            waitTarget = targetDiv;
        }

        // 照譜等待模式：按鍵判定
        function handleWaitHit(key) {
            if (currentConfig.mode !== 'wait' || !waitTarget || waitIndex >= waitNotes.length) return;

            const targetKey = waitNotes[waitIndex];
            if (key === targetKey) {
                waitIndex++;
                spawnWaitTarget();
            } else {
                // 按錯：短暫紅色閃爍提示，不換音
                const inner = waitTarget.querySelector('.inner-circle');
                if (inner) {
                    inner.style.backgroundColor = '#ff5252';
                    inner.style.color = '#fff';
                    setTimeout(() => {
                        if (inner) {
                            inner.style.backgroundColor = '#fff';
                            inner.style.color = '#000';
                        }
                    }, 150);
                }
            }
        }

        // 練習模式：生成單個圓
        function spawnPracticeTarget() {
            if (currentConfig.mode !== 'practice') return;

            if (practiceAnimFrame) {
                cancelAnimationFrame(practiceAnimFrame);
                practiceAnimFrame = null;
            }

            if (practiceTarget && practiceTarget.parentNode) {
                practiceTarget.remove();
                practiceTarget = null;
            }

            practiceGen++;
            const gen = practiceGen;

            const key = practiceKeys[Math.floor(Math.random() * practiceKeys.length)];
            practiceKey = key;

            const x = Math.random() * (window.innerWidth - 160) + 80;
            const y = Math.random() * (window.innerHeight - 160) + 80;

            const targetDiv = document.createElement('div');
            targetDiv.className = 'target-circle';
            targetDiv.style.left = x + 'px';
            targetDiv.style.top = y + 'px';

            const inner = document.createElement('div');
            inner.className = 'inner-circle';
            inner.textContent = practiceKey.toUpperCase();

            const outer = document.createElement('div');
            outer.className = 'outer-ring';

            targetDiv.appendChild(inner);
            targetDiv.appendChild(outer);
            container.appendChild(targetDiv);

            practiceTarget = targetDiv;
            practiceStartTime = performance.now();

            function animatePractice() {
                if (gen !== practiceGen || currentConfig.mode !== 'practice') return;
                const now = performance.now();
                const elapsed = now - practiceStartTime;
                const progress = elapsed / (shrinkDuration * 1000);

                if (progress >= 1.0 + 0.25 / shrinkDuration) {
                    showJudgment('Miss');
                    spawnPracticeTarget();
                    return;
                }

                if (progress <= 1.0) {
                    const currentSize = outerStartRadius * 2 * (1 - progress * (1 - innerRadius / outerStartRadius));
                    outer.style.width = currentSize + 'px';
                    outer.style.height = currentSize + 'px';
                } else {
                    outer.style.width = (innerRadius * 2) + 'px';
                    outer.style.height = (innerRadius * 2) + 'px';
                }

                if (gen === practiceGen) {
                    practiceAnimFrame = requestAnimationFrame(animatePractice);
                }
            }

            practiceAnimFrame = requestAnimationFrame(animatePractice);
        }

        // 練習模式：按鍵判定
        function handlePracticeHit(key) {
            if (currentConfig.mode !== 'practice' || !practiceTarget) return;

            const now = performance.now();
            const elapsed = now - practiceStartTime;
            const diff = Math.abs(elapsed - (shrinkDuration * 1000));

            let judgment = '';
            let points = 0;

            if (key === practiceKey) {
                if (diff < 100) {
                    judgment = 'Perfect';
                    points = 2;
                } else if (diff < 250) {
                    judgment = 'Good';
                    points = 1;
                } else {
                    judgment = 'Miss';
                    points = 0;
                }
            } else {
                judgment = 'Miss';
                points = 0;
            }

            score += points;
            scoreEl.textContent = `Score: ${score}`;
            showJudgment(judgment);
            spawnPracticeTarget();
        }

        function spawnCircle(note) {
            const x = Math.random() * (window.innerWidth - 160) + 80;
            const y = Math.random() * (window.innerHeight - 160) + 80;

            const targetDiv = document.createElement('div');
            targetDiv.className = 'target-circle';
            targetDiv.style.left = x + 'px';
            targetDiv.style.top = y + 'px';

            const inner = document.createElement('div');
            inner.className = 'inner-circle';
            inner.textContent = note.key.toUpperCase();

            const outer = document.createElement('div');
            outer.className = 'outer-ring';

            targetDiv.appendChild(inner);
            targetDiv.appendChild(outer);
            container.appendChild(targetDiv);

            const circleObj = {
                id: note.id,
                key: note.key,
                targetTime: note.targetTime,
                spawnTime: note.spawnTime,
                dom: targetDiv,
                outer: outer,
                state: 'active'
            };

            activeCircles.push(circleObj);
        }

        function startGame() {
            if (currentConfig.mode !== 'song') return;

            if (!loadedSongData || !loadedSongData.chart || loadedSongData.chart.length === 0) {
                const songName = currentConfig.song || 'twinkle';
                centerMsg.textContent = `找不到這首歌：${songName}.yaml`;
                return;
            }

            if (audioCtx.state === 'suspended') {
                audioCtx.resume();
            }

            if (animFrameId) {
                cancelAnimationFrame(animFrameId);
                animFrameId = null;
            }

            activeCircles.forEach(c => {
                if (c.dom && c.dom.parentNode) c.dom.remove();
            });
            activeCircles = [];

            if (currentSourceNode) {
                try { currentSourceNode.stop(); } catch(e) {}
                currentSourceNode.disconnect();
                currentSourceNode = null;
            }

            if (songMasterGain) {
                songMasterGain.disconnect();
            }
            songMasterGain = audioCtx.createGain();
            songMasterGain.connect(audioCtx.destination);

            score = 0;
            scoreEl.textContent = `Score: ${score}`;
            centerUI.style.display = 'none';

            // 複製譜面物件
            chartNotes = loadedSongData.chart.map(n => ({
                id: n.id,
                spawnTime: n.spawnTime,
                targetTime: n.targetTime,
                key: n.key,
                spawned: false
            }));

            gameStartTime = performance.now();
            const songAudioStart = audioCtx.currentTime;

            if (isAudioLoaded && loadedAudioBuffer) {
                // 先等 1.2 秒再播放音檔
                currentSourceNode = audioCtx.createBufferSource();
                currentSourceNode.buffer = loadedAudioBuffer;
                currentSourceNode.connect(audioCtx.destination);
                currentSourceNode.start(songAudioStart + shrinkDuration);
            } else {
                // 電子音依譜唱出
                chartNotes.forEach(n => {
                    playSongNote(n.key, songAudioStart + n.targetTime);
                });
            }

            gameState = 'playing';
            gameSessionId++;
            const currentSession = gameSessionId;

            function gameLoop() {
                if (gameState !== 'playing' || currentSession !== gameSessionId) return;

                const songTime = (performance.now() - gameStartTime) / 1000;

                // 生成時間到達的圓 (目標時間 - 1.2s)
                chartNotes.forEach(note => {
                    if (!note.spawned && songTime >= note.spawnTime) {
                        note.spawned = true;
                        spawnCircle(note);
                    }
                });

                // 更新畫面中的圓
                activeCircles.forEach(circle => {
                    if (circle.state !== 'active') return;

                    const circleElapsed = songTime - circle.spawnTime;
                    const progress = circleElapsed / shrinkDuration;

                    if (progress <= 1.0) {
                        const currentSize = outerStartRadius * 2 * (1 - progress * (1 - innerRadius / outerStartRadius));
                        circle.outer.style.width = currentSize + 'px';
                        circle.outer.style.height = currentSize + 'px';
                    } else {
                        circle.outer.style.width = (innerRadius * 2) + 'px';
                        circle.outer.style.height = (innerRadius * 2) + 'px';

                        // 逾時判定 (超過 Good 判定範圍 250ms 即 Miss)
                        if (songTime > circle.targetTime + 0.25) {
                            circle.state = 'missed';
                            if (circle.dom && circle.dom.parentNode) {
                                circle.dom.remove();
                            }
                            showJudgment('Miss');
                        }
                    }
                });

                activeCircles = activeCircles.filter(c => c.state === 'active');

                // 檢查歌曲是否結束 (最後一音判定完等 0.5s)
                const allSpawned = chartNotes.every(n => n.spawned);
                const lastNoteTarget = chartNotes.length > 0 ? chartNotes[chartNotes.length - 1].targetTime : 0;
                const audioDurationLimit = (isAudioLoaded && loadedAudioBuffer) ? (loadedAudioBuffer.duration + shrinkDuration) : lastNoteTarget;
                const finishTime = Math.max(lastNoteTarget + 0.5, audioDurationLimit + 0.5);

                if (allSpawned && activeCircles.length === 0 && songTime >= finishTime) {
                    endGame();
                    return;
                }

                animFrameId = requestAnimationFrame(gameLoop);
            }

            animFrameId = requestAnimationFrame(gameLoop);
        }

        function endGame() {
            gameState = 'ended';
            if (animFrameId) {
                cancelAnimationFrame(animFrameId);
                animFrameId = null;
            }
            if (currentSourceNode) {
                try { currentSourceNode.stop(); } catch(e) {}
                currentSourceNode.disconnect();
                currentSourceNode = null;
            }
            if (songMasterGain) {
                songMasterGain.disconnect();
            }
            centerTitleEl.textContent = `最終分數: ${score}`;
            centerMsg.textContent = '按空白鍵再玩一次';
            if (audioWarningText && statusMsgEl) {
                statusMsgEl.textContent = audioWarningText;
                statusMsgEl.style.display = 'block';
            }
            centerUI.style.display = 'flex';
        }

        function handleHit(key) {
            if (gameState !== 'playing') return;

            const songTime = (performance.now() - gameStartTime) / 1000;

            const matching = activeCircles.filter(c => c.state === 'active' && c.key === key);
            if (matching.length === 0) {
                return;
            }

            let targetCircle = matching[0];
            let minDiff = Math.abs(songTime - targetCircle.targetTime);
            for (let i = 1; i < matching.length; i++) {
                const diff = Math.abs(songTime - matching[i].targetTime);
                if (diff < minDiff) {
                    minDiff = diff;
                    targetCircle = matching[i];
                }
            }

            const diffMs = minDiff * 1000;
            let judgment = '';
            let points = 0;

            if (diffMs < 100) {
                judgment = 'Perfect';
                points = 2;
            } else if (diffMs < 250) {
                judgment = 'Good';
                points = 1;
            } else {
                judgment = 'Miss';
                points = 0;
            }

            score += points;
            scoreEl.textContent = `Score: ${score}`;
            showJudgment(judgment);

            targetCircle.state = 'hit';
            if (targetCircle.dom && targetCircle.dom.parentNode) {
                targetCircle.dom.remove();
            }
            activeCircles = activeCircles.filter(c => c.state === 'active');
        }

        let isFreeAudioStarted = false;

        async function ensureAudioContextAndFreeAudio() {
            if (audioCtx.state === 'suspended') {
                await audioCtx.resume();
            }
            if (currentConfig.mode === 'free' && !isFreeAudioStarted && isAudioLoaded) {
                isFreeAudioStarted = true;
                if (loadedAudioBuffer) {
                    currentSourceNode = audioCtx.createBufferSource();
                    currentSourceNode.buffer = loadedAudioBuffer;
                    currentSourceNode.loop = true;
                    currentSourceNode.connect(audioCtx.destination);
                    currentSourceNode.start();
                } else if (audioElement) {
                    audioElement.loop = true;
                    audioElement.play().catch(() => {});
                }
            }
        }

        window.addEventListener('pointerdown', async () => {
            await ensureAudioContextAndFreeAudio();
        });

        window.addEventListener('keydown', async (e) => {
            if (e.repeat) return;

            await ensureAudioContextAndFreeAudio();

            const mode = currentConfig.mode;

            if (mode === 'song') {
                if (e.code === 'Space' || e.key === ' ') {
                    e.preventDefault();
                    if (gameState === 'idle' || gameState === 'ended') {
                        startGame();
                    }
                    return;
                }

                const key = e.key.toLowerCase();
                if (keyMap.includes(key)) {
                    if (gameState === 'playing') {
                        handleHit(key);
                    } else {
                        playNote(key);
                    }
                }
            } else if (mode === 'free') {
                if (e.code === 'Space' || e.key === ' ') {
                    e.preventDefault();
                    return;
                }

                const key = e.key.toLowerCase();
                if (keyMap.includes(key)) {
                    playNote(key);
                    showPressedKey(key);
                }
            } else if (mode === 'practice') {
                if (e.code === 'Space' || e.key === ' ') {
                    e.preventDefault();
                    return;
                }

                const key = e.key.toLowerCase();
                if (keyMap.includes(key)) {
                    playNote(key);
                    handlePracticeHit(key);
                }
            } else if (mode === 'wait') {
                if (e.code === 'Space' || e.key === ' ') {
                    e.preventDefault();
                    return;
                }

                const key = e.key.toLowerCase();
                if (keyMap.includes(key)) {
                    playNote(key);
                    handleWaitHit(key);
                }
            }
        });

        // 初始化
        initGame();
