import { useParams } from 'react-router-dom';
import { useEffect, useState, useCallback } from 'react';
import socket from '../services/socket';
import VideoPlayer from '../components/VideoPlayer';
import Chat from '../components/Chat';

const NICKNAME_KEY = 'rave-nickname';
const USER_ID_KEY = 'rave-user-id';

function getOrCreateUserId() {
  let uid = sessionStorage.getItem(USER_ID_KEY);
  if (!uid) {
    uid = Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
    sessionStorage.setItem(USER_ID_KEY, uid);
  }
  return uid;
}

function Room() {
  const { roomId } = useParams();
  const [userId] = useState(() => getOrCreateUserId());
  const [nickname, setNickname] = useState('');
  const [nicknameInput, setNicknameInput] = useState('');
  const [joined, setJoined] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isConnected, setIsConnected] = useState(socket.connected);
  const [isHost, setIsHost] = useState(false);
  const [users, setUsers] = useState([]);
  const [videoUrl, setVideoUrl] = useState(null);
  const [videoType, setVideoType] = useState(null);
  const [useProxy, setUseProxy] = useState(false);
  const [p2pInfo, setP2PInfo] = useState(null);
  const [initialPlayerState, setInitialPlayerState] = useState(null);
  const [showNicknameModal, setShowNicknameModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(true);
  const [initialMessages, setInitialMessages] = useState([]);
  const [error, setError] = useState(null);

  // Join room helper
  const joinRoom = useCallback(
    (nick, uid) => {
      socket.emit('join-room', { roomId, nickname: nick, userId: uid }, (response) => {
        if (response.error) {
          setError(response.error);
          setShowNicknameModal(true);
          setLoading(false);
          return;
        }
        setNickname(nick);
        setNicknameInput(nick);
        localStorage.setItem(NICKNAME_KEY, nick);
        setIsHost(response.isHost);
        setUsers(response.room.users);
        setVideoUrl(response.room.videoUrl);
        setVideoType(response.room.videoType);
        setUseProxy(Boolean(response.room.useProxy));
        setP2PInfo(response.room.p2p || null);
        setInitialPlayerState(response.room.playerState);
        setInitialMessages(response.room.messages || []);
        setJoined(true);
        setShowNicknameModal(false);
        setLoading(false);
      });
    },
    [roomId]
  );

  // Track live Socket.IO connection state
  useEffect(() => {
    const onConnect = () => setIsConnected(true);
    const onDisconnect = () => setIsConnected(false);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);

  // Connect socket + auto-join with saved nickname
  useEffect(() => {
    if (joined || showNicknameModal) return;

    if (!socket.connected) {
      socket.connect();
    }

    const savedNick = localStorage.getItem(NICKNAME_KEY);

    if (!savedNick) {
      setShowNicknameModal(true);
      setLoading(false);
      return;
    }

    setNicknameInput(savedNick);

    // cancelled flag prevents stale join after StrictMode cleanup
    let cancelled = false;

    const doJoin = () => {
      if (cancelled) return;
      joinRoom(savedNick, userId);
    };

    if (socket.connected) {
      doJoin();
    } else {
      socket.on('connect', doJoin);
    }

    return () => {
      cancelled = true;
      socket.off('connect', doJoin);
    };
  }, [joinRoom, joined, showNicknameModal, userId]);

  // Reconnect, server need-rejoin recovery, and iOS Safari background resume
  useEffect(() => {
    if (!joined || !nickname) return;

    const rejoin = () => {
      if (!socket.connected) {
        socket.connect();
        return;
      }
      joinRoom(nickname, userId);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        rejoin();
      }
    };

    socket.on('connect', rejoin);
    socket.on('need-rejoin', rejoin);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      socket.off('connect', rejoin);
      socket.off('need-rejoin', rejoin);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [joined, nickname, userId, joinRoom]);

  // Room event listeners
  useEffect(() => {
    const onUserJoined = (user) => {
      setUsers((prev) =>
        prev.some((u) => u.userId === user.userId)
          ? prev.map((u) => (u.userId === user.userId ? user : u))
          : [...prev, user]
      );
    };

    const onUserLeft = ({ userId }) => {
      setUsers((prev) => prev.filter((u) => u.userId !== userId));
    };

    const onHostChanged = ({ newHostId }) => {
      setIsHost(userId === newHostId);
      setUsers((prev) =>
        prev.map((u) => ({ ...u, isHost: u.userId === newHostId }))
      );
    };

    const onVideoChanged = ({ url, type, useProxy: proxyFlag = false, startTime = 0 }) => {
      setP2PInfo(null);
      setVideoUrl(url);
      setVideoType(type);
      setUseProxy(Boolean(proxyFlag));
      setInitialPlayerState({
        playing: false,
        currentTime: startTime || 0,
        updatedAt: Date.now(),
      });
    };

    const onP2PStarted = (info) => {
      setVideoUrl(null);
      setVideoType('p2p');
      setUseProxy(false);
      setP2PInfo(info);
    };

    const onP2PStopped = () => {
      setP2PInfo(null);
      setVideoType((prev) => (prev === 'p2p' ? null : prev));
    };

    const onNicknameChanged = ({ userId: changedUserId, newNickname }) => {
      setUsers((prev) =>
        prev.map((u) => (u.userId === changedUserId ? { ...u, nickname: newNickname } : u))
      );
      if (changedUserId === userId) {
        setNickname(newNickname);
      }
    };

    socket.on('user-joined', onUserJoined);
    socket.on('user-left', onUserLeft);
    socket.on('host-changed', onHostChanged);
    socket.on('video-changed', onVideoChanged);
    socket.on('p2p-started', onP2PStarted);
    socket.on('p2p-stopped', onP2PStopped);
    socket.on('nickname-changed', onNicknameChanged);

    return () => {
      socket.off('user-joined', onUserJoined);
      socket.off('user-left', onUserLeft);
      socket.off('host-changed', onHostChanged);
      socket.off('video-changed', onVideoChanged);
      socket.off('p2p-started', onP2PStarted);
      socket.off('p2p-stopped', onP2PStopped);
      socket.off('nickname-changed', onNicknameChanged);
    };
  }, [userId]);

  // Manual join from modal
  const handleJoin = () => {
    const nick = nicknameInput.trim();
    if (!nick) return;

    if (!socket.connected) {
      socket.connect();
      socket.once('connect', () => joinRoom(nick, userId));
      return;
    }

    joinRoom(nick, userId);
  };

  // Change nickname
  const handleChangeNickname = (newNick) => {
    socket.emit('change-nickname', { roomId, newNickname: newNick }, (response) => {
      if (response?.error) return;
      setNickname(newNick);
      localStorage.setItem(NICKNAME_KEY, newNick);
    });
  };

  // Loading spinner
  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-[#1a1b26] flex items-center justify-center p-4">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-[#7aa2c7] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#8b9dc3]/60">Подключение к комнате...</p>
        </div>
      </div>
    );
  }

  // Nickname modal
  if (showNicknameModal) {
    return (
      <div className="min-h-[100dvh] bg-[#1a1b26] flex items-center justify-center p-4">
        <div className="bg-[#16161e] rounded-2xl p-6 sm:p-8 w-full max-w-md border border-[#3b4261]">
          <h2 className="text-2xl font-bold text-[#c8d6e5] mb-2">Вход в комнату</h2>
          <p className="text-[#8b9dc3]/60 mb-6">
            Комната: <span className="text-[#8ba4c4] font-mono">{roomId}</span>
          </p>
          {error && (
            <p className="text-[#d4a0b0] text-sm mb-4 bg-[#d4a0b0]/10 px-3 py-2 rounded-lg">{error}</p>
          )}
          <input
            type="text"
            placeholder="Введите ваш никнейм"
            value={nicknameInput}
            onChange={(e) => setNicknameInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
            autoFocus
            maxLength={20}
            className="w-full bg-[#1a1b26] text-white text-base border border-[#3b4261] rounded-xl px-4 py-3 mb-4 focus:outline-none focus:border-[#7aa2c7] placeholder-[#8b9dc3]/25"
          />
          <button
            onClick={handleJoin}
            disabled={!nicknameInput.trim()}
            className="w-full bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] disabled:from-[#2a2e42] disabled:to-[#2a2e42] disabled:text-[#8b9dc3]/30 text-white font-bold py-3 rounded-xl transition-all cursor-pointer disabled:cursor-not-allowed shadow-lg shadow-[#7aa2c7]/10"
          >
            Войти
          </button>
        </div>
      </div>
    );
  }

  // HTTP-safe copy invite link (works on http://100.x.y.z:3001 over Tailscale too)
  const handleCopyInvite = () => {
    const link = window.location.href;
    const finish = () => {
      setCopiedInvite(true);
      setTimeout(() => {
        setCopiedInvite(false);
        setShowInviteModal(false);
      }, 700);
    };

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(finish).catch(() => {
        const area = document.createElement('textarea');
        area.value = link;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
        finish();
      });
      return;
    }

    const area = document.createElement('textarea');
    area.value = link;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
    } catch {
      // ignore
    }
    document.body.removeChild(area);
    finish();
  };

  // Main room layout
  return (
    <div className="h-[100dvh] bg-[#1a1b26] text-white flex flex-col lg:flex-row overflow-hidden relative">
      <VideoPlayer
        isHost={isHost}
        roomId={roomId}
        videoUrl={videoUrl}
        videoType={videoType}
        useProxy={useProxy}
        p2pInfo={p2pInfo}
        initialPlayerState={initialPlayerState}
        userId={userId}
        isChatOpen={isChatOpen}
        onToggleChat={() => setIsChatOpen((prev) => !prev)}
      />
      <div className={`${isChatOpen ? 'flex' : 'hidden lg:flex'} flex-1 lg:flex-none min-h-0`}>
        <Chat
          roomId={roomId}
          nickname={nickname}
          users={users}
          isHost={isHost}
          userId={userId}
          isConnected={isConnected}
          onChangeNickname={handleChangeNickname}
          initialMessages={initialMessages}
          onInviteClick={() => setShowInviteModal(true)}
        />
      </div>

      {/* Invite Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1a1b26]/80 backdrop-blur-sm p-4">
          <div className="bg-[#16161e] rounded-2xl p-6 w-full max-w-sm border border-[#3b4261] shadow-2xl relative">
            <button 
              onClick={() => setShowInviteModal(false)}
              className="absolute top-4 right-4 text-[#8b9dc3]/40 hover:text-[#d4a0b0] transition-colors cursor-pointer"
            >
              ✕
            </button>
            <h3 className="text-xl font-bold text-[#c8d6e5] mb-4">Пригласить друзей</h3>
            <p className="text-[#8b9dc3]/60 text-sm mb-4">
              Отправьте эту ссылку друзьям:
            </p>
            <div className="flex gap-2">
              <input 
                type="text" 
                readOnly 
                value={window.location.href}
                className="flex-1 bg-[#1a1b26] text-[#c8d6e5] text-sm border border-[#3b4261] rounded-xl px-3 py-2 focus:outline-none"
                onClick={(e) => e.target.select()}
              />
              <button
                onClick={handleCopyInvite}
                className="bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white px-4 py-2 rounded-xl text-sm font-bold transition-all cursor-pointer shrink-0 shadow-lg shadow-[#7aa2c7]/10"
              >
                {copiedInvite ? 'Готово ✓' : 'Копировать'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Room;
