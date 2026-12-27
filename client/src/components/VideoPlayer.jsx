import { useRef, useEffect, useCallback, useState } from 'react';
import socket from '../services/socket';
import Hls from 'hls.js';
import DanmakuOverlay from './DanmakuOverlay';
import {
  Maximize,
  Minimize,
  RefreshCw,
  HelpCircle,
  Film,
  Shield,
  MessageSquare,
  AlertTriangle,
  HardDrive,
  MonitorUp,
  Square,
  Volume2,
  VolumeX,
  Play,
  Radio,
} from 'lucide-react';
import { extractYouTubeInfo, parseVideoInput, buildPlaybackSrc } from '../utils/videoUrl';
import { loadYouTubeAPI } from '../utils/youtubeApi';
import {
  captureVideoElementStream,
  createHostPeer,
  createViewerPeer,
} from '../utils/p2pManager';

const TEST_VIDEO = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';

function VideoPlayer({
  isHost,
  roomId,
  videoUrl,
  videoType,
  useProxy = false,
  p2pInfo = null,
  initialPlayerState,
  userId,
  isChatOpen = true,
  onToggleChat,
}) {
  const videoRef = useRef(null);
  const ytHostRef = useRef(null);
  const ytPlayerRef = useRef(null);
  const ytReadyRef = useRef(false);
  const ytLastTimeRef = useRef(0);
  const ytBufferingTimerRef = useRef(null);
  const ytBufferingEmittedRef = useRef(false);

  // P2P WebRTC refs
  const localFileInputRef = useRef(null);
  const localFileUrlRef = useRef(null);
  const localStreamRef = useRef(null);
  const hostVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const hostPeersRef = useRef(new Map());
  const viewerPeerRef = useRef(null);

  const remoteActionUntilRef = useRef(0);
  const desiredPlayingRef = useRef(null);
  const ytPauseLockUntilRef = useRef(0);
  const ytPauseTimersRef = useRef([]);
  const waitingTimerRef = useRef(null);
  const localBufferingEmittedRef = useRef(false);
  const rateResetTimerRef = useRef(null);
  const initialStateAppliedKeyRef = useRef(null);
  const initialPlayerStateRef = useRef(initialPlayerState);
  initialPlayerStateRef.current = initialPlayerState;

  const [urlInput, setUrlInput] = useState('');
  const [proxyMode, setProxyMode] = useState(false);
  const [inputError, setInputError] = useState(null);
  const [videoError, setVideoError] = useState(null);
  const [bufferingMessage, setBufferingMessage] = useState(null);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chatInputText, setChatInputText] = useState('');
  const [isChatInputVisible, setIsChatInputVisible] = useState(false);
  const [needsPlayUnlock, setNeedsPlayUnlock] = useState(false);

  // P2P UI state
  const [localP2PMode, setLocalP2PMode] = useState(null); // null | 'file' | 'screen'
  const [localFileObjectUrl, setLocalFileObjectUrl] = useState(null);
  const [localP2PTitle, setLocalP2PTitle] = useState('');
  const [p2pPeerCount, setP2PPeerCount] = useState(0);
  const [p2pViewerStatus, setP2PViewerStatus] = useState('idle'); // idle | connecting | connected | disconnected | failed
  const [needsUnmute, setNeedsUnmute] = useState(false);
  const [remoteMuted, setRemoteMuted] = useState(false);
  const [remoteVolume, setRemoteVolume] = useState(1);

  const hlsRef = useRef(null);
  const wrapperRef = useRef(null);
  const chatInputRef = useRef(null);

  const isYouTube = videoType === 'youtube';
  const isP2PRoomActive = videoType === 'p2p' && Boolean(p2pInfo?.active);
  const isP2PHost = Boolean(localP2PMode) || (isP2PRoomActive && p2pInfo?.hostUserId === userId);
  const isP2PViewer = isP2PRoomActive && !isP2PHost;
  const isP2P = isP2PHost || isP2PViewer;
  const hasActiveMedia = Boolean(videoUrl) || isP2P;

  const updateHostPeerCount = useCallback(() => {
    let connected = 0;
    hostPeersRef.current.forEach((peer) => {
      const st = peer.pc?.connectionState;
      if (st === 'connected' || st === 'connecting' || st === 'new') {
        connected += 1;
      }
    });
    setP2PPeerCount(connected);
  }, []);

  const cleanupHostP2P = useCallback((emitStop = false) => {
    hostPeersRef.current.forEach((peer) => peer.close());
    hostPeersRef.current.clear();
    setP2PPeerCount(0);

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      localStreamRef.current = null;
    }

    if (localFileUrlRef.current) {
      URL.revokeObjectURL(localFileUrlRef.current);
      localFileUrlRef.current = null;
    }

    if (hostVideoRef.current) {
      hostVideoRef.current.srcObject = null;
      hostVideoRef.current.removeAttribute('src');
    }

    setLocalFileObjectUrl(null);
    setLocalP2PMode(null);
    setLocalP2PTitle('');

    if (emitStop) {
      socket.emit('stop-p2p', { roomId });
    }
  }, [roomId]);

  const cleanupViewerP2P = useCallback(() => {
    if (viewerPeerRef.current) {
      viewerPeerRef.current.close();
      viewerPeerRef.current = null;
    }
    remoteStreamRef.current = null;
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    setP2PViewerStatus('idle');
    setNeedsUnmute(false);
  }, []);

  const markRemoteAction = useCallback((durationMs = 500) => {
    remoteActionUntilRef.current = Math.max(
      remoteActionUntilRef.current,
      Date.now() + durationMs
    );
  }, []);

  const isRemoteGuardActive = useCallback(() => {
    return Date.now() < remoteActionUntilRef.current;
  }, []);

  const getPlayerTime = useCallback(() => {
    if (isP2P) return 0;
    if (isYouTube) {
      if (ytReadyRef.current && ytPlayerRef.current?.getCurrentTime) {
        return ytPlayerRef.current.getCurrentTime() || 0;
      }
      return 0;
    }
    return videoRef.current?.currentTime || 0;
  }, [isYouTube, isP2P]);

  const getPlayerPlaying = useCallback(() => {
    if (isP2P) return true;
    if (isYouTube) {
      if (ytReadyRef.current && ytPlayerRef.current?.getPlayerState) {
        return ytPlayerRef.current.getPlayerState() === 1;
      }
      return false;
    }
    return Boolean(videoRef.current && !videoRef.current.paused);
  }, [isYouTube, isP2P]);

  const applyRemoteSeek = useCallback(
    (time, threshold = 0.5) => {
      if (isP2P || typeof time !== 'number' || !Number.isFinite(time)) return;
      if (isYouTube) {
        if (!ytReadyRef.current || !ytPlayerRef.current?.seekTo) return;
        const curr = ytPlayerRef.current.getCurrentTime?.() || 0;
        if (Math.abs(curr - time) > threshold) {
          markRemoteAction(800);
          ytPlayerRef.current.seekTo(time, true);
          ytLastTimeRef.current = time;
        }
        return;
      }
      if (!videoRef.current) return;
      if (Math.abs(videoRef.current.currentTime - time) > threshold) {
        markRemoteAction(550);
        videoRef.current.currentTime = time;
      }
    },
    [isP2P, isYouTube, markRemoteAction]
  );

  const clearYtPauseTimers = useCallback(() => {
    ytPauseTimersRef.current.forEach((t) => clearTimeout(t));
    ytPauseTimersRef.current = [];
  }, []);

  const applyRemotePlay = useCallback(
    (time) => {
      if (isP2P) return;
      desiredPlayingRef.current = true;
      ytPauseLockUntilRef.current = 0;
      clearYtPauseTimers();

      if (isYouTube) {
        if (!ytReadyRef.current || !ytPlayerRef.current) return;
        markRemoteAction(1100);
        if (typeof time === 'number' && Number.isFinite(time)) {
          const curr = ytPlayerRef.current.getCurrentTime?.() || 0;
          if (Math.abs(curr - time) > 0.8) {
            ytPlayerRef.current.seekTo(time, true);
            ytLastTimeRef.current = time;
          }
        }
        ytPlayerRef.current.playVideo?.();
        setNeedsPlayUnlock(false);
        return;
      }
      if (!videoRef.current) return;
      markRemoteAction(650);
      if (typeof time === 'number' && Number.isFinite(time)) {
        if (Math.abs(videoRef.current.currentTime - time) > 0.5) {
          videoRef.current.currentTime = time;
        }
      }
      videoRef.current
        .play()
        .then(() => setNeedsPlayUnlock(false))
        .catch(() => setNeedsPlayUnlock(true));
    },
    [isP2P, isYouTube, markRemoteAction, clearYtPauseTimers]
  );

  const applyRemotePause = useCallback(
    (time) => {
      if (isP2P) return;
      desiredPlayingRef.current = false;
      setNeedsPlayUnlock(false);

      if (isYouTube) {
        if (!ytReadyRef.current || !ytPlayerRef.current) return;
        clearYtPauseTimers();
        markRemoteAction(1400);
        ytPauseLockUntilRef.current = Date.now() + 2000;

        // Pause FIRST, then seek only if needed, then re-pause because YT seekTo can auto-resume!
        ytPlayerRef.current.pauseVideo?.();
        if (typeof time === 'number' && Number.isFinite(time)) {
          const curr = ytPlayerRef.current.getCurrentTime?.() || 0;
          if (Math.abs(curr - time) > 1.2) {
            ytPlayerRef.current.seekTo(time, true);
            ytLastTimeRef.current = time;
            ytPauseTimersRef.current.push(
              setTimeout(() => {
                if (desiredPlayingRef.current === false) {
                  ytPlayerRef.current?.pauseVideo?.();
                }
              }, 220),
              setTimeout(() => {
                if (desiredPlayingRef.current === false) {
                  ytPlayerRef.current?.pauseVideo?.();
                }
              }, 550)
            );
          }
        }
        return;
      }
      if (!videoRef.current) return;
      markRemoteAction(650);
      videoRef.current.pause();
      if (typeof time === 'number' && Number.isFinite(time)) {
        if (Math.abs(videoRef.current.currentTime - time) > 0.5) {
          videoRef.current.currentTime = time;
        }
      }
    },
    [isP2P, isYouTube, markRemoteAction, clearYtPauseTimers]
  );

  // Sync proxy toggle with current room setting
  useEffect(() => {
    setProxyMode(Boolean(useProxy));
  }, [useProxy]);

  // Clear errors and buffering overlay on source change
  useEffect(() => {
    setVideoError(null);
    setBufferingMessage(null);
    setNeedsPlayUnlock(false);
    desiredPlayingRef.current = null;
    ytPauseLockUntilRef.current = 0;
    clearYtPauseTimers();
    initialStateAppliedKeyRef.current = null;
  }, [videoUrl, videoType, useProxy, p2pInfo?.active, clearYtPauseTimers]);

  // Cleanup everything on unmount
  useEffect(() => {
    return () => {
      if (waitingTimerRef.current) clearTimeout(waitingTimerRef.current);
      if (ytBufferingTimerRef.current) clearTimeout(ytBufferingTimerRef.current);
      if (rateResetTimerRef.current) clearTimeout(rateResetTimerRef.current);
      clearYtPauseTimers();
      cleanupHostP2P(false);
      cleanupViewerP2P();
    };
  }, [cleanupHostP2P, cleanupViewerP2P, clearYtPauseTimers]);

  // --- Attach host screen stream to preview element when mounted ---
  useEffect(() => {
    if (localP2PMode === 'screen' && hostVideoRef.current && localStreamRef.current) {
      hostVideoRef.current.srcObject = localStreamRef.current;
      hostVideoRef.current.play().catch(() => {});
    }
  }, [localP2PMode]);

  // --- Host: start P2P from local video file ---
  const handlePickLocalFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setInputError(null);
    setVideoError(null);
    cleanupHostP2P(false);
    cleanupViewerP2P();

    const objectUrl = URL.createObjectURL(file);
    localFileUrlRef.current = objectUrl;
    setLocalFileObjectUrl(objectUrl);
    setLocalP2PTitle(file.name);
    setLocalP2PMode('file');
  };

  // Once host's local file <video> has loaded data, capture MediaStream & broadcast start-p2p
  const handleHostLocalFileReady = useCallback(() => {
    if (localP2PMode !== 'file' || !hostVideoRef.current || localStreamRef.current) return;

    const videoEl = hostVideoRef.current;
    videoEl.play().catch(() => {});

    const stream = captureVideoElementStream(videoEl);
    if (!stream) {
      setVideoError(
        'Ваш браузер не поддерживает P2P-захват локального файла (captureStream). Попробуйте Chrome/Edge или кнопку «Экран P2P».'
      );
      cleanupHostP2P(false);
      return;
    }

    localStreamRef.current = stream;
    socket.emit('start-p2p', {
      roomId,
      mode: 'file',
      title: localP2PTitle || 'Локальный файл',
    });
  }, [localP2PMode, localP2PTitle, roomId, cleanupHostP2P]);

  // --- Host: start P2P from Screen / Browser Tab (e.g. Kinogo tab with audio) ---
  const handleStartScreenShare = async () => {
    setInputError(null);
    setVideoError(null);

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setVideoError(
        'Захват экрана доступен только на localhost или по HTTPS (в Tailscale: tailscale serve 3001). Для обычного HTTP используйте «Файл P2P».'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      cleanupHostP2P(false);
      cleanupViewerP2P();

      localStreamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0];
      const title = videoTrack?.label || 'Трансляция экрана';

      if (videoTrack) {
        try {
          videoTrack.contentHint = 'motion';
        } catch {
          // ignore
        }
        videoTrack.onended = () => {
          cleanupHostP2P(true);
        };
      }

      setLocalP2PTitle(title);
      setLocalP2PMode('screen');

      socket.emit('start-p2p', {
        roomId,
        mode: 'screen',
        title,
      });
    } catch (err) {
      if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError') {
        setVideoError('Не удалось запустить захват экрана.');
      }
    }
  };

  // --- Viewer: request WebRTC stream when P2P is active ---
  useEffect(() => {
    if (!isP2PViewer) {
      cleanupViewerP2P();
      return;
    }

    setP2PViewerStatus('connecting');
    socket.emit('p2p-request-stream', { roomId });
  }, [isP2PViewer, p2pInfo?.hostSocketId, roomId, cleanupViewerP2P]);

  // --- WebRTC P2P Socket Signaling (Host + Viewer) ---
  useEffect(() => {
    const onViewerReady = async ({ viewerSocketId }) => {
      if (!localStreamRef.current || !viewerSocketId) return;

      const existing = hostPeersRef.current.get(viewerSocketId);
      if (existing) existing.close();

      try {
        const peer = await createHostPeer({
          viewerSocketId,
          stream: localStreamRef.current,
          mode: localP2PMode || 'screen',
          roomId,
          socket,
          onStateChange: (sid, state) => {
            if (state === 'failed' || state === 'closed') {
              const p = hostPeersRef.current.get(sid);
              if (p) {
                p.close();
                hostPeersRef.current.delete(sid);
              }
            }
            updateHostPeerCount();
          },
        });
        hostPeersRef.current.set(viewerSocketId, peer);
        updateHostPeerCount();
      } catch {
        // Viewer can retry via reconnect button
      }
    };

    const onOffer = async ({ fromSocketId, sdp }) => {
      if (!fromSocketId || !sdp) return;
      if (viewerPeerRef.current) {
        viewerPeerRef.current.close();
        viewerPeerRef.current = null;
      }

      setP2PViewerStatus('connecting');
      try {
        const peer = await createViewerPeer({
          hostSocketId: fromSocketId,
          offerSdp: sdp,
          roomId,
          socket,
          onStream: (stream) => {
            remoteStreamRef.current = stream;
            const videoEl = remoteVideoRef.current;
            if (!videoEl) return;
            videoEl.srcObject = stream;
            videoEl.muted = false;
            videoEl.volume = 1;
            setRemoteMuted(false);
            setRemoteVolume(1);
            videoEl
              .play()
              .then(() => {
                setNeedsUnmute(false);
              })
              .catch(() => {
                // Autoplay policy blocked unmuted stream — play muted & show unmute button
                videoEl.muted = true;
                setRemoteMuted(true);
                setNeedsUnmute(true);
                videoEl.play().catch(() => {});
              });
          },
          onStateChange: (state) => {
            if (state === 'connected') setP2PViewerStatus('connected');
            else if (state === 'connecting' || state === 'new') setP2PViewerStatus('connecting');
            else if (state === 'disconnected') setP2PViewerStatus('disconnected');
            else if (state === 'failed') setP2PViewerStatus('failed');
          },
        });
        viewerPeerRef.current = peer;
      } catch {
        setP2PViewerStatus('failed');
      }
    };

    const onAnswer = async ({ fromSocketId, sdp }) => {
      const peer = hostPeersRef.current.get(fromSocketId);
      if (peer && sdp) {
        await peer.handleAnswer(sdp).catch(() => {});
      }
    };

    const onIceCandidate = async ({ fromSocketId, candidate }) => {
      if (!candidate) return;
      const hostPeer = hostPeersRef.current.get(fromSocketId);
      if (hostPeer) {
        await hostPeer.addIceCandidate(candidate);
        return;
      }
      if (viewerPeerRef.current) {
        await viewerPeerRef.current.addIceCandidate(candidate);
      }
    };

    const onP2PStopped = () => {
      cleanupViewerP2P();
      if (localStreamRef.current) {
        cleanupHostP2P(false);
      }
    };

    const onUserLeft = ({ socketId }) => {
      if (!socketId) return;
      const peer = hostPeersRef.current.get(socketId);
      if (peer) {
        peer.close();
        hostPeersRef.current.delete(socketId);
        updateHostPeerCount();
      }
    };

    socket.on('p2p-viewer-ready', onViewerReady);
    socket.on('p2p-offer', onOffer);
    socket.on('p2p-answer', onAnswer);
    socket.on('p2p-ice-candidate', onIceCandidate);
    socket.on('p2p-stopped', onP2PStopped);
    socket.on('user-left', onUserLeft);

    return () => {
      socket.off('p2p-viewer-ready', onViewerReady);
      socket.off('p2p-offer', onOffer);
      socket.off('p2p-answer', onAnswer);
      socket.off('p2p-ice-candidate', onIceCandidate);
      socket.off('p2p-stopped', onP2PStopped);
      socket.off('user-left', onUserLeft);
    };
  }, [roomId, localP2PMode, cleanupHostP2P, cleanupViewerP2P, updateHostPeerCount]);

  // Attach remote stream if video element mounted after ontrack
  useEffect(() => {
    if (isP2PViewer && remoteVideoRef.current && remoteStreamRef.current) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    }
  }, [isP2PViewer]);

  const handleReconnectP2P = () => {
    cleanupViewerP2P();
    setP2PViewerStatus('connecting');
    socket.emit('p2p-request-stream', { roomId });
  };

  const handleUnmuteRemote = () => {
    if (!remoteVideoRef.current) return;
    remoteVideoRef.current.muted = false;
    remoteVideoRef.current.volume = remoteVolume || 1;
    setRemoteMuted(false);
    remoteVideoRef.current.play().catch(() => {});
    setNeedsUnmute(false);
  };

  const handleToggleRemoteMute = () => {
    if (!remoteVideoRef.current) return;
    const nextMuted = !remoteMuted;
    remoteVideoRef.current.muted = nextMuted;
    setRemoteMuted(nextMuted);
    if (!nextMuted) {
      setNeedsUnmute(false);
      remoteVideoRef.current.play().catch(() => {});
    }
  };

  const handleRemoteVolumeChange = (e) => {
    const val = parseFloat(e.target.value);
    setRemoteVolume(val);
    if (!remoteVideoRef.current) return;
    remoteVideoRef.current.volume = val;
    const muted = val === 0;
    remoteVideoRef.current.muted = muted;
    setRemoteMuted(muted);
    if (!muted) setNeedsUnmute(false);
  };

  // --- HTML5 / HLS video initialization ---
  useEffect(() => {
    if (isP2P || isYouTube || !videoRef.current || !videoUrl) return;

    const src = buildPlaybackSrc(videoUrl, useProxy);

    if (videoType === 'hls' && Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
      }

      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
      });

      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          setVideoError(
            useProxy
              ? 'Не удалось загрузить HLS-поток даже через прокси. Проверьте актуальность ссылки.'
              : 'Ошибка загрузки HLS-потока (возможно, CORS или блокировка по Referer/IP).'
          );
        }
      });

      hls.loadSource(src);
      hls.attachMedia(videoRef.current);
      hlsRef.current = hls;
    } else {
      videoRef.current.src = src;
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [isP2P, isYouTube, videoUrl, videoType, useProxy]);

  // --- Apply initial / reconnected player state for HTML5 video ---
  useEffect(() => {
    if (isP2P || isYouTube || !videoRef.current || !videoUrl || !initialPlayerState) return;

    const stateKey = `${videoUrl}|${useProxy}|${initialPlayerState.updatedAt || 0}`;
    if (initialStateAppliedKeyRef.current === stateKey) return;

    const video = videoRef.current;
    const applyState = () => {
      if (initialStateAppliedKeyRef.current === stateKey) return;
      initialStateAppliedKeyRef.current = stateKey;

      const targetTime = initialPlayerState.currentTime || 0;
      if (initialPlayerState.playing) {
        applyRemotePlay(targetTime);
      } else {
        applyRemoteSeek(targetTime, 0.25);
      }
    };

    if (video.readyState >= 2) {
      applyState();
      return;
    }

    video.addEventListener('canplay', applyState, { once: true });
    return () => video.removeEventListener('canplay', applyState);
  }, [isP2P, isYouTube, videoUrl, useProxy, initialPlayerState, applyRemotePlay, applyRemoteSeek]);

  // --- YouTube IFrame Player initialization ---
  useEffect(() => {
    if (isP2P || !isYouTube || !videoUrl || !ytHostRef.current) return;

    const ytInfo = extractYouTubeInfo(videoUrl);
    if (!ytInfo?.videoId) {
      setVideoError('Не удалось извлечь ID видео YouTube из ссылки.');
      return;
    }

    let cancelled = false;
    ytReadyRef.current = false;
    ytLastTimeRef.current = initialPlayerStateRef.current?.currentTime || 0;
    ytBufferingEmittedRef.current = false;

    const hostEl = ytHostRef.current;
    hostEl.innerHTML = '';
    const mountDiv = document.createElement('div');
    mountDiv.style.width = '100%';
    mountDiv.style.height = '100%';
    hostEl.appendChild(mountDiv);

    const supportsCustomFullscreen = Boolean(document.documentElement?.requestFullscreen);

    loadYouTubeAPI()
      .then((YT) => {
        if (cancelled) return;

        const player = new YT.Player(mountDiv, {
          width: '100%',
          height: '100%',
          videoId: ytInfo.videoId,
          playerVars: {
            autoplay: 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
            fs: supportsCustomFullscreen ? 0 : 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              ytReadyRef.current = true;
              const initState = initialPlayerStateRef.current;
              const startAt = initState?.currentTime || 0;
              ytLastTimeRef.current = startAt;
              if (startAt > 0.5) {
                markRemoteAction(900);
                event.target.seekTo(startAt, true);
              }
              if (initState?.playing) {
                markRemoteAction(900);
                event.target.playVideo();
              }
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const state = event.data;
              const curr = event.target.getCurrentTime?.() || 0;

              // Prevent YouTube seekTo from auto-resuming right after a remote pause
              if (
                state === YT.PlayerState.PLAYING &&
                desiredPlayingRef.current === false &&
                Date.now() < ytPauseLockUntilRef.current
              ) {
                event.target.pauseVideo?.();
                return;
              }

              if (isRemoteGuardActive()) {
                ytLastTimeRef.current = curr;
                return;
              }

              if (state === YT.PlayerState.PLAYING) {
                desiredPlayingRef.current = true;
                ytPauseLockUntilRef.current = 0;
                if (ytBufferingTimerRef.current) {
                  clearTimeout(ytBufferingTimerRef.current);
                  ytBufferingTimerRef.current = null;
                }
                if (ytBufferingEmittedRef.current) {
                  ytBufferingEmittedRef.current = false;
                  socket.emit('player-ready', { roomId, currentTime: curr });
                }
                ytLastTimeRef.current = curr;
                socket.emit('player-play', { roomId, currentTime: curr });
              } else if (state === YT.PlayerState.PAUSED) {
                desiredPlayingRef.current = false;
                if (ytBufferingTimerRef.current) {
                  clearTimeout(ytBufferingTimerRef.current);
                  ytBufferingTimerRef.current = null;
                }
                ytLastTimeRef.current = curr;
                socket.emit('player-pause', { roomId, currentTime: curr });
              } else if (state === YT.PlayerState.BUFFERING) {
                if (Math.abs(curr - ytLastTimeRef.current) > 1.8) {
                  ytLastTimeRef.current = curr;
                  socket.emit('player-seek', { roomId, currentTime: curr });
                } else {
                  if (ytBufferingTimerRef.current) clearTimeout(ytBufferingTimerRef.current);
                  ytBufferingTimerRef.current = setTimeout(() => {
                    if (
                      !cancelled &&
                      !isRemoteGuardActive() &&
                      ytPlayerRef.current?.getPlayerState?.() === YT.PlayerState.BUFFERING
                    ) {
                      ytBufferingEmittedRef.current = true;
                      socket.emit('player-buffering', { roomId });
                    }
                  }, 600);
                }
              }
            },
            onError: (event) => {
              if (cancelled) return;
              const code = event.data;
              if (code === 101 || code === 150) {
                setVideoError('Автор этого ролика запретил его встраивание в сторонние плееры.');
              } else if (code === 100) {
                setVideoError('Видео YouTube не найдено или имеет ограниченный доступ.');
              } else {
                setVideoError('Ошибка воспроизведения YouTube-видео.');
              }
            },
          },
        });

        ytPlayerRef.current = player;
      })
      .catch((err) => {
        if (!cancelled) {
          setVideoError(err.message || 'Не удалось загрузить плеер YouTube.');
        }
      });

    const pollInterval = setInterval(() => {
      if (cancelled || !ytReadyRef.current || !ytPlayerRef.current?.getCurrentTime) return;
      const state = ytPlayerRef.current.getPlayerState?.();
      const curr = ytPlayerRef.current.getCurrentTime() || 0;

      if (state === 2 && !isRemoteGuardActive() && Math.abs(curr - ytLastTimeRef.current) > 1.2) {
        ytLastTimeRef.current = curr;
        socket.emit('player-seek', { roomId, currentTime: curr });
        return;
      }

      if (state === 1 || state === 2) {
        ytLastTimeRef.current = curr;
      }
    }, 500);

    return () => {
      cancelled = true;
      clearInterval(pollInterval);
      if (ytBufferingTimerRef.current) {
        clearTimeout(ytBufferingTimerRef.current);
        ytBufferingTimerRef.current = null;
      }
      ytReadyRef.current = false;
      if (ytPlayerRef.current?.destroy) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore destroy errors
        }
      }
      ytPlayerRef.current = null;
      hostEl.innerHTML = '';
    };
  }, [isP2P, isYouTube, videoUrl, roomId, markRemoteAction, isRemoteGuardActive]);

  // Apply updated initialPlayerState on YouTube reconnect
  useEffect(() => {
    if (isP2P || !isYouTube || !ytReadyRef.current || !initialPlayerState) return;
    const stateKey = `yt|${videoUrl}|${initialPlayerState.updatedAt || 0}`;
    if (initialStateAppliedKeyRef.current === stateKey) return;
    initialStateAppliedKeyRef.current = stateKey;

    if (initialPlayerState.playing) {
      applyRemotePlay(initialPlayerState.currentTime || 0);
    } else {
      applyRemoteSeek(initialPlayerState.currentTime || 0, 0.5);
    }
  }, [isP2P, isYouTube, videoUrl, initialPlayerState, applyRemotePlay, applyRemoteSeek]);

  // --- Periodic Heartbeat (playing & paused) to eliminate drift & play/pause mismatch ---
  useEffect(() => {
    if (!videoUrl || isP2P) return;

    const timer = setInterval(() => {
      if (isRemoteGuardActive()) return;
      const playing = getPlayerPlaying();
      const currentTime = getPlayerTime();
      socket.emit('player-heartbeat', { roomId, currentTime, playing });
    }, 3000);

    return () => clearInterval(timer);
  }, [videoUrl, isP2P, roomId, getPlayerPlaying, getPlayerTime, isRemoteGuardActive]);

  // --- Local HTML5 video interaction handlers ---

  const handlePlay = useCallback(() => {
    setNeedsPlayUnlock(false);
    if (isRemoteGuardActive() || !videoRef.current) return;
    desiredPlayingRef.current = true;
    if (waitingTimerRef.current) {
      clearTimeout(waitingTimerRef.current);
      waitingTimerRef.current = null;
    }
    socket.emit('player-play', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId, isRemoteGuardActive]);

  const handlePause = useCallback(() => {
    if (isRemoteGuardActive() || !videoRef.current) return;
    desiredPlayingRef.current = false;
    if (waitingTimerRef.current) {
      clearTimeout(waitingTimerRef.current);
      waitingTimerRef.current = null;
    }
    socket.emit('player-pause', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId, isRemoteGuardActive]);

  const handleSeeked = useCallback(() => {
    if (isRemoteGuardActive() || !videoRef.current) return;
    socket.emit('player-seek', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId, isRemoteGuardActive]);

  const handleWaiting = useCallback(() => {
    if (!videoRef.current || isRemoteGuardActive() || videoRef.current.paused) return;
    if (waitingTimerRef.current) clearTimeout(waitingTimerRef.current);
    waitingTimerRef.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused && !isRemoteGuardActive()) {
        localBufferingEmittedRef.current = true;
        socket.emit('player-buffering', { roomId });
      }
    }, 400);
  }, [roomId, isRemoteGuardActive]);

  const handleCanPlay = useCallback(() => {
    if (waitingTimerRef.current) {
      clearTimeout(waitingTimerRef.current);
      waitingTimerRef.current = null;
    }
    if (!videoRef.current || !localBufferingEmittedRef.current) return;
    localBufferingEmittedRef.current = false;
    socket.emit('player-ready', { roomId, currentTime: videoRef.current.currentTime });
  }, [roomId]);

  const handleVideoError = useCallback(() => {
    if (!videoUrl) return;
    setVideoError(
      useProxy
        ? 'Не удалось воспроизвести видео даже через прокси. Возможно, ссылка устарела.'
        : 'Видео не загрузилось (часто из-за защиты Kinogo по IP/Referer).'
    );
  }, [videoUrl, useProxy]);

  // --- Manual Sync & Buffering Dismiss ---
  const requestSync = useCallback(() => {
    socket.emit('request-sync', { roomId });
  }, [roomId]);

  const dismissBuffering = useCallback(() => {
    socket.emit('cancel-buffering', { roomId });
  }, [roomId]);

  // --- Fullscreen & Keyboard Shortcuts (with iOS Safari webkitEnterFullscreen fallback) ---
  const toggleFullscreen = useCallback(() => {
    const activeVideo = isP2PHost
      ? hostVideoRef.current
      : isP2PViewer
      ? remoteVideoRef.current
      : videoRef.current;

    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      if (wrapperRef.current?.requestFullscreen) {
        wrapperRef.current.requestFullscreen().catch(() => {});
      } else if (wrapperRef.current?.webkitRequestFullscreen) {
        wrapperRef.current.webkitRequestFullscreen();
      } else if (activeVideo && typeof activeVideo.webkitEnterFullscreen === 'function') {
        activeVideo.webkitEnterFullscreen();
      }
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    } else if (document.webkitExitFullscreen) {
      document.webkitExitFullscreen();
    }
  }, [isP2PHost, isP2PViewer]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = !!document.fullscreenElement;
      setIsFullscreen(active);
      if (!active) {
        setIsChatInputVisible(false);
        setChatInputText('');
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const sendFullscreenChat = useCallback(() => {
    if (chatInputText.trim()) {
      socket.emit('chat-message', { roomId, message: chatInputText.trim() });
    }
    setChatInputText('');
    setIsChatInputVisible(false);
  }, [chatInputText, roomId]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      const isInputActive = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);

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
        return;
      }

      if (isInputActive) return;
      if (!hasActiveMedia) return;

      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      const activeVideoEl = isP2PHost && localP2PMode === 'file' ? hostVideoRef.current : !isP2P && !isYouTube ? videoRef.current : null;
      if (activeVideoEl) {
        if (e.key === ' ') {
          e.preventDefault();
          if (activeVideoEl.paused) activeVideoEl.play().catch(() => {});
          else activeVideoEl.pause();
          return;
        }
        if (e.key.toLowerCase() === 'arrowleft') {
          e.preventDefault();
          activeVideoEl.currentTime = Math.max(0, activeVideoEl.currentTime - 5);
          return;
        }
        if (e.key.toLowerCase() === 'arrowright') {
          e.preventDefault();
          const dur = Number.isFinite(activeVideoEl.duration)
            ? activeVideoEl.duration
            : activeVideoEl.currentTime + 5;
          activeVideoEl.currentTime = Math.min(dur, activeVideoEl.currentTime + 5);
          return;
        }
      }

      if (isFullscreen && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const isLetterOrEnter =
          e.key === 'Enter' ||
          (e.key.length === 1 && e.key !== ' ' && e.key.toLowerCase() !== 'f');
        if (isLetterOrEnter) {
          const initialText = e.key === 'Enter' ? '' : e.key;
          setIsChatInputVisible(true);
          setChatInputText(initialText);
          e.preventDefault();
          setTimeout(() => {
            if (chatInputRef.current) {
              chatInputRef.current.focus();
              const pos = initialText.length;
              chatInputRef.current.setSelectionRange(pos, pos);
            }
          }, 0);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isFullscreen,
    isChatInputVisible,
    isYouTube,
    isP2P,
    isP2PHost,
    localP2PMode,
    hasActiveMedia,
    toggleFullscreen,
    sendFullscreenChat,
  ]);

  const handleChatInputChange = (e) => {
    const val = e.target.value;
    setChatInputText(val);
    if (val === '') {
      setIsChatInputVisible(false);
      e.target.blur();
    }
  };

  // --- Listen for remote player commands (URL / HLS / YouTube modes) ---
  useEffect(() => {
    const onPlay = ({ currentTime }) => applyRemotePlay(currentTime);
    const onPause = ({ currentTime }) => applyRemotePause(currentTime);
    const onSeek = ({ currentTime }) => applyRemoteSeek(currentTime, 0.5);

    const onBufferingStarted = ({ userId: bufferingUserId, nickname }) => {
      if (isP2P) return;
      if (bufferingUserId === userId) {
        setBufferingMessage('Слабое соединение, загружаем...');
      } else {
        setBufferingMessage(`Ожидание загрузки у: ${nickname || 'кого-то'}`);
        applyRemotePause();
      }
    };

    const onBufferingResolved = ({ currentTime, playing }) => {
      if (isP2P) return;
      setBufferingMessage(null);
      if (playing) {
        applyRemotePlay(currentTime);
      } else {
        applyRemotePause(currentTime);
      }
    };

    const onProvideSyncTime = () => {
      if (isP2P) return;
      socket.emit('sync-time-provided', {
        roomId,
        currentTime: getPlayerTime(),
        playing: getPlayerPlaying(),
      });
    };

    const onForceSync = ({ currentTime, playing }) => {
      if (isP2P) return;
      if (typeof playing === 'boolean') {
        if (playing) applyRemotePlay(currentTime);
        else applyRemotePause(currentTime);
      } else {
        applyRemoteSeek(currentTime, 0.3);
      }
    };

    const onSyncHeartbeat = ({ currentTime, playing }) => {
      if (isP2P || isRemoteGuardActive()) return;
      const localTime = getPlayerTime();
      const localPlaying = getPlayerPlaying();
      const diff = currentTime - localTime;
      const absDiff = Math.abs(diff);

      // Reconcile play/pause mismatch automatically in both directions
      if (playing && !localPlaying) {
        applyRemotePlay(currentTime);
        return;
      }
      if (!playing && localPlaying) {
        applyRemotePause(currentTime);
        return;
      }
      if (!playing) {
        if (absDiff > 1.5) applyRemoteSeek(currentTime, 1.0);
        return;
      }

      if (isYouTube) {
        if (absDiff > 1.8) {
          applyRemoteSeek(currentTime, 1.5);
        }
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      if (playing && !video.paused && absDiff > 0.45 && absDiff <= 2.0) {
        video.playbackRate = diff > 0 ? 1.06 : 0.94;
        if (rateResetTimerRef.current) clearTimeout(rateResetTimerRef.current);
        rateResetTimerRef.current = setTimeout(() => {
          if (videoRef.current) videoRef.current.playbackRate = 1.0;
        }, 2000);
      } else if (absDiff > 2.0) {
        video.playbackRate = 1.0;
        applyRemoteSeek(currentTime, 1.5);
      }
    };

    socket.on('player-play', onPlay);
    socket.on('player-pause', onPause);
    socket.on('player-seek', onSeek);
    socket.on('buffering-started', onBufferingStarted);
    socket.on('buffering-resolved', onBufferingResolved);
    socket.on('provide-sync-time', onProvideSyncTime);
    socket.on('force-sync', onForceSync);
    socket.on('sync-heartbeat', onSyncHeartbeat);

    return () => {
      socket.off('player-play', onPlay);
      socket.off('player-pause', onPause);
      socket.off('player-seek', onSeek);
      socket.off('buffering-started', onBufferingStarted);
      socket.off('buffering-resolved', onBufferingResolved);
      socket.off('provide-sync-time', onProvideSyncTime);
      socket.off('force-sync', onForceSync);
      socket.off('sync-heartbeat', onSyncHeartbeat);
    };
  }, [
    roomId,
    userId,
    isP2P,
    isYouTube,
    applyRemotePlay,
    applyRemotePause,
    applyRemoteSeek,
    getPlayerTime,
    getPlayerPlaying,
    isRemoteGuardActive,
  ]);

  // --- Host: load video URL ---
  const handleLoadVideo = () => {
    setInputError(null);
    const parsed = parseVideoInput(urlInput);
    if (parsed.error) {
      setInputError(parsed.error);
      return;
    }

    if (localP2PMode) {
      cleanupHostP2P(false);
    }

    socket.emit('set-video', {
      roomId,
      url: parsed.url,
      type: parsed.type,
      useProxy: parsed.type !== 'youtube' && proxyMode,
      startTime: parsed.startTime || 0,
    });
    setUrlInput('');
  };

  const handleRetryWithProxy = () => {
    if (!isHost || !videoUrl || isYouTube) return;
    setProxyMode(true);
    socket.emit('set-video', {
      roomId,
      url: videoUrl,
      type: videoType || 'mp4',
      useProxy: true,
      startTime: getPlayerTime(),
    });
  };

  const handleLoadTestVideo = () => {
    setInputError(null);
    if (localP2PMode) {
      cleanupHostP2P(false);
    }
    socket.emit('set-video', {
      roomId,
      url: TEST_VIDEO,
      type: 'mp4',
      useProxy: false,
      startTime: 0,
    });
  };

  const viewerStatusLabel =
    p2pViewerStatus === 'connected'
      ? 'P2P · Подключено'
      : p2pViewerStatus === 'connecting'
      ? 'P2P · Подключение...'
      : p2pViewerStatus === 'disconnected'
      ? 'P2P · Переподключение...'
      : p2pViewerStatus === 'failed'
      ? 'P2P · Ошибка соединения'
      : 'P2P · Поток';

  return (
    <div className="w-full lg:flex-1 flex flex-col bg-[#1a1b26] min-w-0 shrink-0 lg:shrink relative">
      {/* Hidden local video file picker for P2P file streaming */}
      <input
        ref={localFileInputRef}
        type="file"
        accept="video/*"
        onChange={handlePickLocalFile}
        className="hidden"
      />

      {/* Control Bar (responsive for mobile & desktop) */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 p-2.5 sm:p-4 bg-[#16161e] border-b border-[#2a2e42] shrink-0 shadow-md z-10">
        {isHost ? (
          <>
            <div className="w-full sm:flex-1 sm:min-w-[180px] relative flex items-center">
              <input
                type="text"
                placeholder="YouTube, .mp4 (Kinogo) или .m3u8..."
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (inputError) setInputError(null);
                }}
                onKeyDown={(e) => e.key === 'Enter' && handleLoadVideo()}
                className="w-full bg-[#1a1b26] text-white text-base sm:text-sm border border-[#3b4261] rounded-xl px-3.5 py-2 sm:py-2.5 focus:outline-none focus:border-[#7aa2c7] transition-colors placeholder-[#8b9dc3]/25 shadow-inner"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 flex-1 sm:flex-none">
              <button
                onClick={handleLoadVideo}
                disabled={!urlInput.trim()}
                className="bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] disabled:from-gray-700 disabled:to-gray-800 text-white text-xs sm:text-sm font-bold px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-xl transition-all shadow-lg shadow-[#7aa2c7]/15 cursor-pointer disabled:cursor-not-allowed shrink-0 active:scale-95"
              >
                Загрузить
              </button>
              <button
                onClick={() => localFileInputRef.current?.click()}
                className={`text-xs sm:text-sm font-bold px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer shrink-0 border flex items-center gap-1.5 active:scale-95 ${
                  localP2PMode === 'file'
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                    : 'bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] border-[#3b4261]'
                }`}
                title="Открыть локальный видеофайл с ПК и раздавать друзьям напрямую по P2P"
              >
                <HardDrive size={15} />
                <span>Файл P2P</span>
              </button>
              <button
                onClick={handleStartScreenShare}
                className={`text-xs sm:text-sm font-bold px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer shrink-0 border flex items-center gap-1.5 active:scale-95 ${
                  localP2PMode === 'screen'
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                    : 'bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] border-[#3b4261]'
                }`}
                title="Транслировать вкладку браузера (например Kinogo) или экран по P2P со звуком"
              >
                <MonitorUp size={15} />
                <span className="hidden sm:inline">Экран P2P</span>
              </button>
              {isP2PHost && (
                <button
                  onClick={() => cleanupHostP2P(true)}
                  className="bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-400/40 text-xs sm:text-sm font-bold px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer shrink-0 flex items-center gap-1.5 active:scale-95"
                  title="Остановить P2P-трансляцию"
                >
                  <Square size={14} />
                  <span>Стоп</span>
                </button>
              )}
              <button
                onClick={() => setProxyMode((prev) => !prev)}
                className={`text-xs sm:text-sm font-bold px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer shrink-0 border flex items-center gap-1.5 active:scale-95 ${
                  proxyMode
                    ? 'bg-[#d4a0b0]/20 text-[#d4a0b0] border-[#d4a0b0]/50'
                    : 'bg-[#24283b] hover:bg-[#2f354d] text-[#8b9dc3]/70 border-[#3b4261]'
                }`}
                title="Проксировать MP4/HLS через сервер (выручает для Kinogo при 403/CORS)"
              >
                <Shield size={15} />
                <span className="hidden md:inline">Прокси</span>
              </button>
              <button
                onClick={() => setShowHelpModal(true)}
                className="bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] text-sm font-medium w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-xl transition-all cursor-pointer shrink-0 border border-[#3b4261] active:scale-95"
                title="Как загрузить видео (YouTube / Kinogo / P2P)?"
              >
                <HelpCircle size={17} />
              </button>
              <button
                onClick={handleLoadTestVideo}
                className="bg-[#24283b] hover:bg-[#2f354d] text-[#d4a0b0] text-xs sm:text-sm px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer whitespace-nowrap shrink-0 border border-[#3b4261] font-bold active:scale-95 flex items-center gap-1.5"
                title="Big Buck Bunny (тестовое видео)"
              >
                <Film size={15} />
                <span className="hidden xl:inline">Тест</span>
              </button>
            </div>
          </>
        ) : (
          <div className="flex-1 text-xs sm:text-sm text-[#8b9dc3]/70 flex items-center gap-2 font-medium truncate">
            {isP2PViewer ? (
              <>
                <Radio size={15} className="text-emerald-400 shrink-0 animate-pulse" />
                <span className="truncate">
                  {p2pInfo?.title || 'P2P-поток от Хоста'}
                </span>
              </>
            ) : videoUrl ? (
              isYouTube ? 'YouTube · Синхронный просмотр' : 'Воспроизведение видео...'
            ) : (
              'Ожидание видео от Хоста...'
            )}
          </div>
        )}

        {/* Right side: Manual Sync / P2P Reconnect + Mobile Chat Toggle */}
        <div className="flex items-center gap-1.5 sm:gap-2 ml-auto">
          {videoUrl && !isP2P && (
            <button
              onClick={requestSync}
              className="bg-[#7aa2c7]/10 hover:bg-[#7aa2c7]/20 text-[#8ba4c4] text-xs sm:text-sm font-bold px-3 sm:px-3.5 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer border border-[#7aa2c7]/25 flex items-center gap-1.5 active:scale-95"
              title="Принудительная синхронизация с ведущим"
            >
              <RefreshCw size={15} />
              <span>Синхр</span>
            </button>
          )}
          {isP2PViewer && (
            <button
              onClick={handleReconnectP2P}
              className="bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs sm:text-sm font-bold px-3 py-2 sm:py-2.5 rounded-xl transition-all cursor-pointer border border-emerald-400/30 flex items-center gap-1.5 active:scale-95"
              title="Переподключиться к P2P-потоку хоста"
            >
              <RefreshCw size={15} />
              <span>Поток</span>
            </button>
          )}
          {onToggleChat && (
            <button
              onClick={onToggleChat}
              className={`lg:hidden text-xs font-bold px-2.5 py-2 rounded-xl transition-all cursor-pointer border flex items-center gap-1.5 active:scale-95 ${
                isChatOpen
                  ? 'bg-[#7aa2c7]/20 text-[#8ba4c4] border-[#7aa2c7]/40'
                  : 'bg-[#24283b] text-[#8b9dc3]/70 border-[#3b4261]'
              }`}
              title={isChatOpen ? 'Свернуть чат' : 'Показать чат'}
            >
              <MessageSquare size={15} />
            </button>
          )}
        </div>

        {inputError && (
          <p className="w-full text-xs text-[#d4a0b0] bg-[#d4a0b0]/10 px-3 py-1.5 rounded-lg">
            {inputError}
          </p>
        )}
      </div>

      {/* Pushinema status bar */}
      <div className="flex items-center justify-between gap-2 px-3 sm:px-4 py-1 sm:py-1.5 bg-[#16161e]">
        <h2
          className="text-xs sm:text-sm font-bold tracking-widest uppercase"
          style={{
            color: '#ff6b9d',
            textShadow:
              '0 0 10px rgba(255, 107, 157, 0.6), 0 0 20px rgba(255, 107, 157, 0.3), 0 0 40px rgba(255, 107, 157, 0.15)',
          }}
        >
          PUSHINEMA
        </h2>
        {isP2PHost ? (
          <span className="text-[10px] sm:text-xs text-emerald-300 font-semibold flex items-center gap-1.5 truncate">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
            P2P {localP2PMode === 'screen' ? 'Экран' : 'Файл'} · зрителей: {p2pPeerCount}
          </span>
        ) : isP2PViewer ? (
          <span
            className={`text-[10px] sm:text-xs font-semibold flex items-center gap-1.5 ${
              p2pViewerStatus === 'connected'
                ? 'text-emerald-300'
                : p2pViewerStatus === 'failed'
                ? 'text-rose-300'
                : 'text-[#8ba4c4]'
            }`}
          >
            {viewerStatusLabel}
          </span>
        ) : videoUrl ? (
          <span className="text-[10px] sm:text-xs text-[#8b9dc3]/50 font-semibold uppercase tracking-wider">
            {isYouTube
              ? 'YouTube'
              : useProxy
              ? `${videoType?.toUpperCase() || 'VIDEO'} · Proxy`
              : videoType?.toUpperCase() || 'VIDEO'}
          </span>
        ) : null}
      </div>

      {/* Video Surface */}
      <div
        ref={wrapperRef}
        className={`relative flex items-center justify-center bg-black overflow-hidden group ${
          isChatOpen
            ? 'w-full aspect-video max-h-[42dvh] lg:max-h-none lg:aspect-auto lg:flex-1 lg:min-h-0'
            : 'flex-1 min-h-0 w-full'
        }`}
        onDoubleClick={!isYouTube ? toggleFullscreen : undefined}
      >
        {hasActiveMedia ? (
          <>
            {isP2PHost ? (
              <video
                ref={hostVideoRef}
                src={localP2PMode === 'file' ? localFileObjectUrl || undefined : undefined}
                controls={localP2PMode === 'file'}
                autoPlay
                playsInline
                muted={localP2PMode === 'screen'}
                onLoadedData={handleHostLocalFileReady}
                className="w-full h-full object-contain"
              />
            ) : isP2PViewer ? (
              <>
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="w-full h-full object-contain"
                />
                {p2pViewerStatus !== 'connected' && (
                  <div className="absolute inset-0 flex items-center justify-center bg-[#1a1b26]/75 z-10 p-4">
                    <div className="bg-[#16161e]/95 border border-[#3b4261] text-[#c8d6e5] px-6 py-4 rounded-2xl flex flex-col items-center gap-3 shadow-2xl">
                      {p2pViewerStatus !== 'failed' && (
                        <div className="w-7 h-7 border-4 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                      )}
                      <p className="text-sm font-bold text-center">{viewerStatusLabel}</p>
                      <button
                        onClick={handleReconnectP2P}
                        className="bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] text-xs font-bold px-3.5 py-1.5 rounded-lg border border-[#3b4261] cursor-pointer"
                      >
                        Переподключить поток
                      </button>
                    </div>
                  </div>
                )}
                {needsUnmute && p2pViewerStatus === 'connected' && (
                  <button
                    onClick={handleUnmuteRemote}
                    className="absolute bottom-14 left-1/2 -translate-x-1/2 z-20 bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white text-sm font-bold px-5 py-2.5 rounded-2xl shadow-2xl flex items-center gap-2 cursor-pointer active:scale-95"
                  >
                    <Volume2 size={18} /> Включить звук
                  </button>
                )}
                {p2pViewerStatus === 'connected' && (
                  <div className="absolute bottom-2.5 left-2.5 z-20 flex items-center gap-2 bg-[#16161e]/80 backdrop-blur-md px-3 py-1.5 rounded-xl border border-[#3b4261]/60 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-300">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                      LIVE
                    </span>
                    <button
                      onClick={handleToggleRemoteMute}
                      className="text-[#c8d6e5] hover:text-white cursor-pointer p-1"
                      title={remoteMuted ? 'Включить звук' : 'Выключить звук'}
                    >
                      {remoteMuted || remoteVolume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                    </button>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={remoteMuted ? 0 : remoteVolume}
                      onChange={handleRemoteVolumeChange}
                      className="w-16 sm:w-20 accent-[#7aa2c7] cursor-pointer"
                    />
                  </div>
                )}
              </>
            ) : isYouTube ? (
              <div ref={ytHostRef} className="w-full h-full" />
            ) : (
              <>
                <video
                  ref={videoRef}
                  controls
                  playsInline
                  referrerPolicy="no-referrer"
                  onPlay={handlePlay}
                  onPause={handlePause}
                  onSeeked={handleSeeked}
                  onWaiting={handleWaiting}
                  onCanPlay={handleCanPlay}
                  onError={handleVideoError}
                  className={`w-full h-full object-contain ${
                    bufferingMessage ? 'opacity-50' : 'opacity-100'
                  } transition-opacity`}
                />
                {needsPlayUnlock && (
                  <button
                    onClick={() => {
                      setNeedsPlayUnlock(false);
                      videoRef.current?.play().catch(() => {});
                      requestSync();
                    }}
                    className="absolute inset-0 m-auto w-fit h-fit z-20 bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white text-sm sm:text-base font-bold px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-2 cursor-pointer active:scale-95"
                  >
                    <Play size={18} /> Запустить синхронно
                  </button>
                )}
              </>
            )}

            <DanmakuOverlay isFullscreen={isFullscreen} />

            {/* Fullscreen toggle button (always accessible on touch, hover on desktop) */}
            <button
              onClick={toggleFullscreen}
              className="absolute top-2.5 right-2.5 z-20 bg-[#16161e]/80 hover:bg-[#16161e] text-[#c8d6e5] px-2.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all border border-[#3b4261]/60 active:scale-95 cursor-pointer opacity-80 sm:opacity-0 sm:group-hover:opacity-100"
              title={isFullscreen ? 'Выйти из полного экрана (F)' : 'На весь экран (F)'}
            >
              {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
            </button>

            {/* Fullscreen Chat Input */}
            {isChatInputVisible && isFullscreen && (
              <div className="absolute bottom-16 sm:bottom-20 left-1/2 -translate-x-1/2 w-[90%] sm:w-2/3 max-w-2xl z-20">
                <input
                  ref={chatInputRef}
                  type="text"
                  value={chatInputText}
                  onChange={handleChatInputChange}
                  placeholder="Напишите сообщение в чат..."
                  className="w-full bg-black/40 text-base sm:text-lg px-4 py-3 rounded-xl border border-white/25 focus:outline-none focus:border-white/60 shadow-2xl backdrop-blur-md"
                  style={{
                    color: '#ffffff',
                    WebkitTextFillColor: '#ffffff',
                    textShadow: '0 2px 4px rgba(0,0,0,0.8)',
                  }}
                />
              </div>
            )}

            {/* Playback Error Banner */}
            {videoError && (
              <div className="absolute inset-x-3 bottom-14 sm:inset-x-auto sm:bottom-16 sm:max-w-lg z-20 bg-[#16161e]/95 border border-[#d4a0b0]/40 text-[#c8d6e5] rounded-2xl p-4 shadow-2xl backdrop-blur-md flex flex-col gap-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle size={18} className="text-[#d4a0b0] shrink-0 mt-0.5" />
                  <p className="text-xs sm:text-sm leading-snug">{videoError}</p>
                </div>
                {isHost && !isYouTube && !isP2P && !useProxy && (
                  <button
                    onClick={handleRetryWithProxy}
                    className="self-start bg-[#d4a0b0]/20 hover:bg-[#d4a0b0]/30 text-[#d4a0b0] border border-[#d4a0b0]/40 text-xs font-bold px-3.5 py-1.5 rounded-xl transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <Shield size={14} /> Попробовать через прокси
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="text-center px-4 max-w-md">
            <p className="text-4xl sm:text-5xl mb-3">🎬</p>
            <p className="text-gray-400 text-sm sm:text-base">
              {isHost
                ? 'Вставьте ссылку на YouTube / Kinogo или запустите «Файл P2P» / «Экран P2P»'
                : 'Ожидание видео или P2P-потока от Хоста...'}
            </p>
          </div>
        )}

        {/* Buffering Overlay */}
        {bufferingMessage && !isP2P && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#1a1b26]/80 z-20 p-4">
            <div className="bg-[#16161e]/95 text-[#c8d6e5] px-5 py-4 sm:px-8 sm:py-5 rounded-2xl flex flex-col sm:flex-row items-center gap-3 sm:gap-5 border border-[#3b4261] backdrop-blur-md shadow-2xl">
              <div className="w-7 h-7 sm:w-8 sm:h-8 border-4 border-[#d4a0b0] border-t-transparent rounded-full animate-spin shrink-0" />
              <p className="font-bold text-sm sm:text-lg text-center sm:text-left">
                {bufferingMessage}
              </p>
              <button
                onClick={dismissBuffering}
                className="bg-[#24283b] hover:bg-[#2f354d] text-[#8ba4c4] text-xs font-bold px-3 py-1.5 rounded-lg border border-[#3b4261] cursor-pointer shrink-0"
              >
                Продолжить
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Help Modal */}
      {showHelpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1a1b26]/80 backdrop-blur-sm p-4">
          <div className="bg-[#16161e] text-[#c8d6e5] rounded-3xl p-6 sm:p-8 w-full max-w-lg max-h-[90dvh] overflow-y-auto border border-[#3b4261] shadow-[0_0_50px_-12px_rgba(0,0,0,0.8)] relative">
            <button
              onClick={() => setShowHelpModal(false)}
              className="absolute top-4 right-5 text-[#8b9dc3] hover:text-[#d4a0b0] transition-colors cursor-pointer text-2xl font-bold"
            >
              &times;
            </button>
            <h3 className="text-xl sm:text-2xl font-bold mb-4 text-[#8ba4c4]">
              Как смотреть вместе? 🍿
            </h3>

            <div className="space-y-3.5 text-xs sm:text-sm text-[#8b9dc3]/90 leading-relaxed mb-6">
              <div className="bg-[#1a1b26] p-3.5 rounded-2xl border border-[#2a2e42]">
                <p className="font-bold text-emerald-300 mb-1">1. P2P-поток (Файл или Экран) — без рассинхрона</p>
                <p>
                  Нажмите <strong className="text-[#c8d6e5]">«Файл P2P»</strong>, чтобы выбрать скачанный фильм с диска, или{' '}
                  <strong className="text-[#c8d6e5]">«Экран P2P»</strong>, чтобы раздать вкладку браузера (например Kinogo) со звуком напрямую другу по WebRTC.
                </p>
              </div>

              <div className="bg-[#1a1b26] p-3.5 rounded-2xl border border-[#2a2e42]">
                <p className="font-bold text-[#c8d6e5] mb-1">2. YouTube</p>
                <p>
                  Вставьте обычную ссылку (<strong className="text-[#8ba4c4]">youtube.com/watch?v=...</strong>,{' '}
                  <strong className="text-[#8ba4c4]">youtu.be/...</strong> или Shorts) и нажмите «Загрузить».
                </p>
              </div>

              <div className="bg-[#1a1b26] p-3.5 rounded-2xl border border-[#2a2e42]">
                <p className="font-bold text-[#c8d6e5] mb-2">3. Kinogo и прямые ссылки (.mp4 / .m3u8)</p>
                <ol className="list-decimal pl-5 space-y-1.5 font-medium">
                  <li>Откройте фильм на Kinogo и нажмите <strong className="text-[#d4a0b0]">F12</strong> → вкладка <strong className="text-[#d4a0b0]">Network</strong>.</li>
                  <li>В фильтре введите <strong className="text-[#8ba4c4]">mp4</strong> или <strong className="text-[#8ba4c4]">m3u8</strong> и запустите воспроизведение.</li>
                  <li>ПКМ по файлу → <strong className="text-[#8ba4c4]">Copy URL</strong> и вставьте в поле выше.</li>
                  <li>
                    Если у друга не грузится (403 / привязка к IP), включите кнопку{' '}
                    <strong className="text-[#d4a0b0]">«Прокси»</strong>.
                  </li>
                </ol>
              </div>
            </div>

            <button
              onClick={() => setShowHelpModal(false)}
              className="w-full bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white font-bold py-3 rounded-xl shadow-lg shadow-[#7aa2c7]/15 transition-all active:scale-95 cursor-pointer"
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
