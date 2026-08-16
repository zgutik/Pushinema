import { useRef, useEffect, useCallback, useState } from 'react';
import socket from '../services/socket';
import Hls from 'hls.js';
import DanmakuOverlay from './DanmakuOverlay';
import { Maximize, RefreshCw, HelpCircle, Film } from 'lucide-react';

const TEST_VIDEO = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';

function VideoPlayer({ isHost, roomId, videoUrl, videoType, initialPlayerState, userId }) {
  const videoRef = useRef(null);
  const isRemoteAction = useRef(false);
  const remoteActionTimeoutRef = useRef(null);
  
  useEffect(() => {
    return () => {
      if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current);
    };
  }, []);

  const initialStateApplied = useRef(false);
  
  const [urlInput, setUrlInput] = useState('');
  const [bufferingMessage, setBufferingMessage] = useState(null);
  const [isParsing, setIsParsing] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chatInputText, setChatInputText] = useState('');
  const [isChatInputVisible, setIsChatInputVisible] = useState(false);
  
  const hlsRef = useRef(null);
  const wrapperRef = useRef(null);
  const chatInputRef = useRef(null);

  // HLS.js initialization
  useEffect(() => {
    if (!videoRef.current || !videoUrl) return;

    if (videoType === 'hls' && Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
      }
      
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
      });
      
      hls.loadSource(videoUrl);
      hls.attachMedia(videoRef.current);
      hlsRef.current = hls;
    } else {
      // For mp4 or native HLS support (Safari)
      videoRef.current.src = videoUrl;
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [videoUrl, videoType]);

  // Apply initial player state when joining mid-playback
  useEffect(() => {
    if (!videoRef.current || !videoUrl || initialStateApplied.current) return;
    if (!initialPlayerState) return;

    const handleInitialCanPlay = () => {
      if (initialStateApplied.current) return;
      initialStateApplied.current = true;

      videoRef.current.currentTime = initialPlayerState.currentTime || 0;
      if (initialPlayerState.playing) {
        isRemoteAction.current = true;
        videoRef.current.play().catch(() => {}).finally(() => {
          if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
        });
      }
    };

    const video = videoRef.current;
    video.addEventListener('canplay', handleInitialCanPlay, { once: true });
    return () => video.removeEventListener('canplay', handleInitialCanPlay);
  }, [videoUrl, initialPlayerState]);

  // --- Local user interaction handlers ---

  const handlePlay = useCallback(() => {
    if (isRemoteAction.current || !videoRef.current) return;
    socket.emit('player-play', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId]);

  const handlePause = useCallback(() => {
    if (isRemoteAction.current || !videoRef.current) return;
    socket.emit('player-pause', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId]);

  const handleSeeked = useCallback(() => {
    if (isRemoteAction.current || !videoRef.current) return;
    socket.emit('player-seek', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId]);

  // --- Buffering sync handlers (Strict Sync) ---

  const handleWaiting = useCallback(() => {
    if (!videoRef.current || isRemoteAction.current) return;
    socket.emit('player-buffering', { roomId });
  }, [roomId]);

  const handleCanPlay = useCallback(() => {
    if (!videoRef.current || isRemoteAction.current) return;
    socket.emit('player-ready', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId]);

  // --- Manual Sync ---
  const requestSync = useCallback(() => {
    socket.emit('request-sync', { roomId });
  }, [roomId]);

  // --- Keyboard Shortcuts & Fullscreen ---
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      if (wrapperRef.current.requestFullscreen) {
        wrapperRef.current.requestFullscreen().catch(() => {});
      }
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
      // Hide chat input if we exit fullscreen
      if (!document.fullscreenElement) {
        setIsChatInputVisible(false);
        setChatInputText('');
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const sendFullscreenChat = () => {
    if (chatInputText.trim()) {
      socket.emit('chat-message', { roomId, message: chatInputText.trim() });
    }
    setChatInputText('');
    setIsChatInputVisible(false);
  };

  useEffect(() => {
    const handleKeyDown = (e) => {
      const isInputActive = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
      
      // If we are currently typing in our fullscreen chat input
      if (isChatInputVisible && isInputActive) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setChatInputText('');
          setIsChatInputVisible(false);
          document.activeElement.blur();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          sendFullscreenChat();
          document.activeElement.blur();
        }
        return; // Let other keys type normally
      }

      // If user is typing in some OTHER input (like the URL bar or sidebar chat)
      if (isInputActive) return;

      const video = videoRef.current;
      if (!video) return;

      // Smart Hotkeys when not typing
      if (e.key === ' ') {
        e.preventDefault();
        if (video.paused) video.play();
        else video.pause();
        return;
      }
      if (e.key.toLowerCase() === 'arrowleft') {
        e.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 5);
        return;
      }
      if (e.key.toLowerCase() === 'arrowright') {
        e.preventDefault();
        video.currentTime = Math.min(video.duration, video.currentTime + 5);
        return;
      }
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      // If in fullscreen, video is playing, and user pressed Enter or a letter
      if (isFullscreen && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const isLetterOrEnter = e.key === 'Enter' || (e.key.length === 1 && e.key !== ' ' && e.key.toLowerCase() !== 'f');
        if (isLetterOrEnter) {
          // Open chat input and start typing
          setIsChatInputVisible(true);
          setChatInputText(e.key === 'Enter' ? '' : e.key);
          e.preventDefault();
          setTimeout(() => {
            if (chatInputRef.current) {
              chatInputRef.current.focus();
              // Move cursor to the end
              chatInputRef.current.setSelectionRange(1, 1);
            }
          }, 0);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen, isChatInputVisible, chatInputText, roomId]);

  // Handle chat input text change
  const handleChatInputChange = (e) => {
    const val = e.target.value;
    setChatInputText(val);
    if (val === '') {
      setIsChatInputVisible(false);
      e.target.blur();
    }
  };

  // --- Listen for remote player commands ---

  useEffect(() => {
    const applyTime = (time) => {
      if (Math.abs(videoRef.current.currentTime - time) > 0.5) {
        videoRef.current.currentTime = time;
      }
    };

    const onPlay = ({ currentTime }) => {
      if (!videoRef.current) return;
      isRemoteAction.current = true;
      applyTime(currentTime);
      videoRef.current.play().catch(() => {}).finally(() => {
        if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
      });
    };

    const onPause = ({ currentTime }) => {
      if (!videoRef.current) return;
      isRemoteAction.current = true;
      applyTime(currentTime);
      videoRef.current.pause();
      if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
    };

    const onSeek = ({ currentTime }) => {
      if (!videoRef.current) return;
      isRemoteAction.current = true;
      applyTime(currentTime);
      if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
    };

    const onBufferingStarted = ({ userId: bufferingUserId, nickname }) => {
      if (!videoRef.current) return;
      
      if (bufferingUserId === userId) {
        setBufferingMessage('Слабое соединение, загружаем...');
      } else {
        setBufferingMessage(`Ожидание загрузки у: ${nickname || 'кого-то'}`);
        isRemoteAction.current = true;
        videoRef.current.pause();
        if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
      }
    };

    const onBufferingResolved = ({ currentTime, playing }) => {
      if (!videoRef.current) return;
      setBufferingMessage(null);
      
      isRemoteAction.current = true;
      applyTime(currentTime);
      
      if (playing) {
        videoRef.current.play().catch(() => {}).finally(() => {
          if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
        });
      } else {
        videoRef.current.pause();
        if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
      }
    };

    // Someone requested sync, provide our time
    const onProvideSyncTime = () => {
      if (!videoRef.current) return;
      socket.emit('sync-time-provided', { 
        roomId, 
        currentTime: videoRef.current.currentTime 
      });
    };

    // Server forced a sync to this time
    const onForceSync = ({ currentTime }) => {
      if (!videoRef.current) return;
      isRemoteAction.current = true;
      applyTime(currentTime);
      if (remoteActionTimeoutRef.current) clearTimeout(remoteActionTimeoutRef.current); remoteActionTimeoutRef.current = setTimeout(() => { isRemoteAction.current = false; }, 100);
    };

    socket.on('player-play', onPlay);
    socket.on('player-pause', onPause);
    socket.on('player-seek', onSeek);
    socket.on('buffering-started', onBufferingStarted);
    socket.on('buffering-resolved', onBufferingResolved);
    socket.on('provide-sync-time', onProvideSyncTime);
    socket.on('force-sync', onForceSync);

    return () => {
      socket.off('player-play', onPlay);
      socket.off('player-pause', onPause);
      socket.off('player-seek', onSeek);
      socket.off('buffering-started', onBufferingStarted);
      socket.off('buffering-resolved', onBufferingResolved);
      socket.off('provide-sync-time', onProvideSyncTime);
      socket.off('force-sync', onForceSync);
    };
  }, [roomId, userId]);

  // --- Host: load video URL ---

  const handleLoadVideo = async () => {
    const url = urlInput.trim();
    if (!url) return;

    const isDirect = url.includes('.mp4') || url.includes('.m3u8') || url.includes('commondatastorage');
    
    if (isDirect) {
      const type = url.includes('.m3u8') ? 'hls' : 'mp4';
      socket.emit('set-video', { roomId, url, type });
      setUrlInput('');
    } else {
      // Need to parse external URL
      setIsParsing(true);
      try {
        const response = await fetch('/api/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url })
        });
        
        const data = await response.json();
        
        if (response.ok && data.url) {
          socket.emit('set-video', { roomId, url: data.url, type: data.type });
          setUrlInput('');
        } else {
          if (data.logs) {
            console.error('Парсинг логи (последние запросы):', data.logs);
          }
          alert('Ошибка парсинга: ' + (data.error || 'Не удалось найти видео') + '\nСмотрите консоль (F12) для логов.');
        }
      } catch (err) {
        alert('Ошибка соединения с сервером парсинга');
      } finally {
        setIsParsing(false);
      }
    }
  };

  const handleLoadTestVideo = () => {
    socket.emit('set-video', { roomId, url: TEST_VIDEO, type: 'mp4' });
  };

  return (
    <div className="flex-1 flex flex-col bg-[#1a1b26] min-w-0 relative">
      {/* Control Bar (URL for Host, Sync for everyone) */}
      <div className="flex gap-3 p-4 bg-[#16161e] border-b border-[#2a2e42] shrink-0 shadow-md z-10">
        {isHost ? (
          <>
            <div className="flex-1 relative flex items-center">
              <input
                type="text"
                placeholder="Вставьте прямую ссылку на видео (mp4 или m3u8)..."
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleLoadVideo()}
                className="w-full bg-[#1a1b26] text-white text-sm border border-[#3b4261] rounded-xl px-4 py-2.5 focus:outline-none focus:border-[#7aa2c7] transition-colors placeholder-[#8b9dc3]/20 shadow-inner"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleLoadVideo}
                disabled={!urlInput.trim() || isParsing}
                className="bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] disabled:from-gray-700 disabled:to-gray-800 text-white text-sm font-bold px-5 py-2.5 rounded-xl transition-all shadow-lg shadow-[#7aa2c7]/15 cursor-pointer disabled:cursor-not-allowed shrink-0 hover:scale-105 active:scale-95"
              >
                {isParsing ? 'Парсинг...' : 'Загрузить'}
              </button>
              <button
                onClick={() => setShowHelpModal(true)}
                className="bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] text-sm font-medium w-10 h-10 flex items-center justify-center rounded-xl transition-all cursor-pointer shrink-0 border border-[#3b4261] hover:scale-110 active:scale-95"
                title="Как получить ссылку на фильм?"
              >
                <HelpCircle size={18} />
              </button>
            </div>
            <button
              onClick={handleLoadTestVideo}
              className="bg-[#24283b] hover:bg-[#2f354d] text-[#d4a0b0] text-sm px-4 py-2.5 rounded-xl transition-all cursor-pointer whitespace-nowrap shrink-0 border border-[#3b4261] font-bold hover:scale-105 active:scale-95 flex items-center gap-2"
              title="Big Buck Bunny (тестовое видео)"
            >
              <Film size={16} /> Тест
            </button>
          </>
        ) : (
          <div className="flex-1 text-sm text-[#8b9dc3]/60 flex items-center font-medium">
            {videoUrl ? 'Воспроизведение видео...' : 'Ожидание видео от Хоста...'}
          </div>
        )}
        
        {/* Manual Sync Button (always visible if video is loaded) */}
        {videoUrl && (
          <button
            onClick={requestSync}
            className="bg-[#7aa2c7]/10 hover:bg-[#7aa2c7]/20 text-[#8ba4c4] text-sm font-bold px-4 py-2.5 rounded-xl transition-all cursor-pointer border border-[#7aa2c7]/25 flex items-center gap-2 hover:scale-105 active:scale-95"
            title="Принудительная синхронизация (запросить у хоста текущее время)"
          >
            <RefreshCw size={16} /> Синхр
          </button>
        )}
      </div>

      {/* Pushinema label */}
      <div className="flex items-center px-4 py-1.5 bg-[#16161e]">
        <h2 
          className="text-sm font-bold tracking-widest uppercase flex-1"
          style={{ 
            color: '#ff6b9d', 
            textShadow: '0 0 10px rgba(255, 107, 157, 0.6), 0 0 20px rgba(255, 107, 157, 0.3), 0 0 40px rgba(255, 107, 157, 0.15)' 
          }}
        >
          PUSHINEMA
        </h2>
      </div>

      <div 
        ref={wrapperRef}
        className="flex-1 relative flex items-center justify-center min-h-0 bg-black overflow-hidden group"
        onDoubleClick={toggleFullscreen}
      >
        {videoUrl ? (
          <>
            <video
              ref={videoRef}
              controls
              onPlay={handlePlay}
              onPause={handlePause}
              onSeeked={handleSeeked}
              onWaiting={handleWaiting}
              onCanPlay={handleCanPlay}
              className={`w-full h-full object-contain ${bufferingMessage ? 'opacity-50' : 'opacity-100'} transition-opacity`}
            />
            <DanmakuOverlay roomId={roomId} isFullscreen={isFullscreen} />

            {/* Fullscreen button inside video */}
            {!isFullscreen && (
              <button
                onClick={toggleFullscreen}
                className="absolute top-3 right-3 z-20 bg-[#16161e]/70 hover:bg-[#16161e]/90 text-[#c8d6e5] px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all border border-[#3b4261]/50 hover:scale-105 active:scale-95 cursor-pointer opacity-0 group-hover:opacity-100"
                title="На весь экран (F)"
              >
                <Maximize size={14} />
              </button>
            )}
            
            {/* Fullscreen Chat Input */}
            {isChatInputVisible && isFullscreen && (
              <div className="absolute bottom-20 left-1/2 -translate-x-1/2 w-2/3 max-w-2xl z-20">
                <input
                  ref={chatInputRef}
                  type="text"
                  value={chatInputText}
                  onChange={handleChatInputChange}
                  placeholder="Напишите сообщение в чат..."
                  className="w-full bg-black/30 text-lg px-4 py-3 rounded-xl border border-white/20 focus:outline-none focus:border-white/50 shadow-2xl backdrop-blur-md"
                  style={{ color: '#ffffff', WebkitTextFillColor: '#ffffff', textShadow: '0 2px 4px rgba(0,0,0,0.8)' }}
                />
              </div>
            )}
          </>
        ) : (
          <div className="text-center">
            <p className="text-5xl mb-4">🎬</p>
            <p className="text-gray-500 text-lg">
              {isHost ? 'Вставьте ссылку на видео или нажмите «Тест»' : 'Ожидание видео от Хоста...'}
            </p>
          </div>
        )}

        {/* Buffering Overlay */}
        {bufferingMessage && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#1a1b26]/80 z-10 pointer-events-none">
            <div className="bg-[#16161e]/90 text-[#c8d6e5] px-8 py-5 rounded-2xl flex items-center gap-5 border border-[#3b4261] backdrop-blur-md shadow-2xl">
              <div className="w-8 h-8 border-4 border-[#d4a0b0] border-t-transparent rounded-full animate-spin" />
              <p className="font-bold text-xl">{bufferingMessage}</p>
            </div>
          </div>
        )}
      </div>
      {/* Help Modal */}
      {showHelpModal && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#1a1b26]/80 backdrop-blur-sm p-4">
          <div className="bg-[#16161e] text-[#c8d6e5] rounded-3xl p-8 w-full max-w-lg border border-[#3b4261] shadow-[0_0_50px_-12px_rgba(0,0,0,0.8)] relative">
            <button 
              onClick={() => setShowHelpModal(false)}
              className="absolute top-5 right-5 text-[#8b9dc3] hover:text-[#d4a0b0] transition-colors cursor-pointer text-2xl font-bold"
            >
              &times;
            </button>
            <h3 className="text-2xl font-bold mb-4 text-[#8ba4c4]">Как получить ссылку на фильм? 🍿</h3>
            <p className="text-[#8b9dc3]/80 text-sm mb-6 leading-relaxed">
              Многие сайты блокируют ботов, поэтому лучше всего вставлять прямую ссылку на видеопоток. 
              Вот как её легко получить:
            </p>
            <ol className="list-decimal pl-5 text-sm text-[#8b9dc3]/90 space-y-3 mb-8 font-medium">
              <li>Откройте сайт с фильмом в вашем браузере.</li>
              <li>Нажмите <strong className="text-[#d4a0b0]">F12</strong> (или Ctrl+Shift+I), чтобы открыть инструменты разработчика.</li>
              <li>Перейдите во вкладку <strong className="text-[#d4a0b0]">Network</strong> (Сеть).</li>
              <li>В поле поиска (Filter) введите <strong className="text-[#8ba4c4]">m3u8</strong> или <strong className="text-[#8ba4c4]">mp4</strong>.</li>
              <li>Запустите фильм на сайте.</li>
              <li>В списке появится файл (например, index.m3u8). Нажмите на него правой кнопкой мыши &rarr; <strong className="text-[#8ba4c4]">Copy</strong> &rarr; <strong className="text-[#8ba4c4]">Copy URL</strong>.</li>
              <li>Вставьте скопированную ссылку сюда!</li>
            </ol>
            <button 
              onClick={() => setShowHelpModal(false)}
              className="w-full bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white font-bold py-3 rounded-xl shadow-lg shadow-[#7aa2c7]/15 transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
            >
              Понятно, спасибо!
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default VideoPlayer;
