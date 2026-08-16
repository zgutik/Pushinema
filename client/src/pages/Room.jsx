import { useParams } from 'react-router-dom';
import { useEffect, useState, useCallback } from 'react';
import socket from '../services/socket';
import VideoPlayer from '../components/VideoPlayer';
import Chat from '../components/Chat';

const NICKNAME_KEY = 'rave-nickname';
const USER_ID_KEY = 'rave-user-id';

function Room() {
  const { roomId } = useParams();
  const [nickname, setNickname] = useState('');
  const [nicknameInput, setNicknameInput] = useState('');
  const [joined, setJoined] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isHost, setIsHost] = useState(false);
  const [users, setUsers] = useState([]);
  const [videoUrl, setVideoUrl] = useState(null);
  const [videoType, setVideoType] = useState(null);
  const [initialPlayerState, setInitialPlayerState] = useState(null);
  const [showNicknameModal, setShowNicknameModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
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
        setInitialPlayerState(response.room.playerState);
        setInitialMessages(response.room.messages || []);
        setJoined(true);
        setShowNicknameModal(false);
        setLoading(false);
      });
    },
    [roomId]
  );

  // Connect socket + auto-join with saved nickname
  useEffect(() => {
    if (joined || showNicknameModal) return;

    if (!socket.connected) {
      socket.connect();
    }

    const savedNick = localStorage.getItem(NICKNAME_KEY);
    let savedUserId = localStorage.getItem(USER_ID_KEY);
    
    if (!savedUserId) {
      savedUserId = Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
      localStorage.setItem(USER_ID_KEY, savedUserId);
    }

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
      joinRoom(savedNick, savedUserId);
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
  }, [joinRoom, joined, showNicknameModal]);

  // Reconnect logic
  useEffect(() => {
    if (!joined) return;
    const handleReconnect = () => {
      const uid = localStorage.getItem(USER_ID_KEY);
      if (uid && nickname) joinRoom(nickname, uid);
    };
    socket.on('connect', handleReconnect);
    return () => socket.off('connect', handleReconnect);
  }, [joined, nickname, joinRoom]);

  // Room event listeners
  useEffect(() => {
    const onUserJoined = (user) => {
      setUsers((prev) => [...prev, user]);
    };

    const onUserLeft = ({ userId }) => {
      setUsers((prev) => prev.filter((u) => u.userId !== userId));
    };

    const onHostChanged = ({ newHostId }) => {
      setIsHost(localStorage.getItem('rave-user-id') === newHostId);
      setUsers((prev) =>
        prev.map((u) => ({ ...u, isHost: u.userId === newHostId }))
      );
    };

    const onVideoChanged = ({ url, type }) => {
      setVideoUrl(url);
      setVideoType(type);
    };

    const onNicknameChanged = ({ userId, newNickname }) => {
      setUsers((prev) =>
        prev.map((u) => (u.userId === userId ? { ...u, nickname: newNickname } : u))
      );
      if (userId === localStorage.getItem('rave-user-id')) {
        setNickname(newNickname);
      }
    };

    socket.on('user-joined', onUserJoined);
    socket.on('user-left', onUserLeft);
    socket.on('host-changed', onHostChanged);
    socket.on('video-changed', onVideoChanged);
    socket.on('nickname-changed', onNicknameChanged);

    return () => {
      socket.off('user-joined', onUserJoined);
      socket.off('user-left', onUserLeft);
      socket.off('host-changed', onHostChanged);
      socket.off('video-changed', onVideoChanged);
      socket.off('nickname-changed', onNicknameChanged);
    };
  }, []);

  // Manual join from modal
  const handleJoin = () => {
    const nick = nicknameInput.trim();
    if (!nick) return;
    
    let uid = localStorage.getItem(USER_ID_KEY);
    if (!uid) {
      uid = Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
      localStorage.setItem(USER_ID_KEY, uid);
    }
    
    joinRoom(nick, uid);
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
      <div className="min-h-screen bg-[#1a1b26] flex items-center justify-center">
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
      <div className="min-h-screen bg-[#1a1b26] flex items-center justify-center">
        <div className="bg-[#16161e] rounded-2xl p-8 w-full max-w-md border border-[#3b4261]">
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
            className="w-full bg-[#1a1b26] text-white border border-[#3b4261] rounded-xl px-4 py-3 mb-4 focus:outline-none focus:border-[#7aa2c7] placeholder-[#8b9dc3]/25"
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

  // Main room layout
  const currentUserId = localStorage.getItem(USER_ID_KEY);

  return (
    <div className="h-screen bg-[#1a1b26] text-white flex overflow-hidden relative">
      <VideoPlayer
        isHost={isHost}
        roomId={roomId}
        videoUrl={videoUrl}
        videoType={videoType}
        initialPlayerState={initialPlayerState}
        userId={currentUserId}
      />
      <Chat
        roomId={roomId}
        nickname={nickname}
        users={users}
        isHost={isHost}
        userId={currentUserId}
        onChangeNickname={handleChangeNickname}
        initialMessages={initialMessages}
        onInviteClick={() => setShowInviteModal(true)}
      />

      {/* Invite Modal */}
      {showInviteModal && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#1a1b26]/80 backdrop-blur-sm">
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
                onClick={() => {
                  navigator.clipboard.writeText(window.location.href);
                  setShowInviteModal(false);
                }}
                className="bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] text-white px-4 py-2 rounded-xl text-sm font-bold transition-all cursor-pointer shrink-0 shadow-lg shadow-[#7aa2c7]/10"
              >
                Копировать
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Room;
