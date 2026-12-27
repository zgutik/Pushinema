const { v4: uuidv4 } = require('uuid');

const BUFFERING_TIMEOUT_MS = 12000;
const ALLOWED_VIDEO_TYPES = new Set(['mp4', 'hls', 'youtube', 'p2p']);

function addSystemMessage(room, io, text) {
  const msg = {
    id: `sys-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    system: true,
    text,
    timestamp: Date.now(),
  };
  room.messages.push(msg);
  if (room.messages.length > 200) room.messages.shift();
  io.to(room.id).emit('chat-message', msg);
}

function getEffectivePlayerState(room) {
  const state = room.playerState;
  const now = Date.now();
  const baseTime = Number.isFinite(state.currentTime) ? state.currentTime : 0;
  if (state.playing && state.updatedAt && room.bufferingUsers.size === 0) {
    const elapsedSec = Math.max(0, (now - state.updatedAt) / 1000);
    return {
      playing: true,
      currentTime: baseTime + elapsedSec,
      updatedAt: now,
    };
  }
  return {
    playing: Boolean(state.playing),
    currentTime: baseTime,
    updatedAt: now,
  };
}

function clearBufferingTimeout(room) {
  if (room.bufferingTimeout) {
    clearTimeout(room.bufferingTimeout);
    room.bufferingTimeout = null;
  }
}

function resolveBuffering(room, io, overrideTime = null, overridePlaying = null) {
  clearBufferingTimeout(room);
  room.bufferingUsers.clear();

  const currentTime =
    typeof overrideTime === 'number' && Number.isFinite(overrideTime)
      ? overrideTime
      : getEffectivePlayerState(room).currentTime;
  const playing =
    typeof overridePlaying === 'boolean' ? overridePlaying : room.playerState.playing;

  room.playerState.currentTime = currentTime;
  room.playerState.playing = playing;
  room.playerState.updatedAt = Date.now();

  io.to(room.id).emit('buffering-resolved', { currentTime, playing });
}

function sanitizeTime(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function isValidHttpUrl(str) {
  if (typeof str !== 'string') return false;
  try {
    const parsed = new URL(str.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function requireRoomMember(socket, rooms, roomId) {
  const room = rooms.get(roomId);
  if (!room) return null;
  const userId = socket.data.userId;
  if (!userId || !room.users.some((u) => u.userId === userId)) {
    socket.emit('need-rejoin', { roomId });
    return null;
  }
  if (!socket.rooms.has(roomId)) {
    socket.join(roomId);
  }
  return { room, userId };
}

const disconnectTimers = new Map();

function setupSocketHandlers(io, rooms) {
  io.on('connection', (socket) => {

    // Create a new room
    socket.on('create-room', (callback) => {
      const roomId = uuidv4().slice(0, 8);
      rooms.set(roomId, {
        id: roomId,
        hostId: null, // assigned when first user joins
        lastControllerId: null,
        bufferingUsers: new Set(),
        bufferingTimeout: null,
        users: [],
        messages: [],
        videoUrl: null,
        videoType: null, // 'mp4' | 'hls' | 'youtube' | 'p2p'
        useProxy: false,
        p2p: null, // { active, mode: 'file' | 'screen', title, hostSocketId, hostUserId }
        playerState: {
          playing: false,
          currentTime: 0,
          updatedAt: Date.now(),
        },
      });
      callback?.({ roomId });
    });

    // Join an existing room
    socket.on('join-room', ({ roomId, nickname, userId }, callback) => {
      const room = rooms.get(roomId);
      if (!room) {
        return callback?.({ error: 'Комната не найдена' });
      }

      const cleanNick = String(nickname || '').trim().slice(0, 24);
      const cleanUserId = String(userId || '').trim().slice(0, 64);
      if (!cleanNick || !cleanUserId) {
        return callback?.({ error: 'Некорректный никнейм' });
      }

      socket.join(roomId);
      socket.data.roomId = roomId;
      socket.data.nickname = cleanNick;
      socket.data.userId = cleanUserId;

      const timerKey = `${roomId}_${cleanUserId}`;
      if (disconnectTimers.has(timerKey)) {
        clearTimeout(disconnectTimers.get(timerKey));
        disconnectTimers.delete(timerKey);
      }

      let user = room.users.find((u) => u.userId === cleanUserId);

      if (user) {
        // Reconnecting
        user.id = socket.id;
        user.nickname = cleanNick;

        // If the P2P host reloaded/reconnected with a new socket, the old MediaStream is gone
        if (room.p2p && room.p2p.hostUserId === cleanUserId && room.p2p.hostSocketId !== socket.id) {
          room.p2p = null;
          if (room.videoType === 'p2p') room.videoType = null;
          io.to(roomId).emit('p2p-stopped');
        }
      } else {
        // New user
        if (room.users.length === 0 && !room.hostId) {
          room.hostId = cleanUserId;
        }

        user = {
          id: socket.id,
          userId: cleanUserId,
          nickname: cleanNick,
          isHost: room.hostId === cleanUserId,
        };
        room.users.push(user);

        socket.to(roomId).emit('user-joined', user);
        addSystemMessage(room, io, `${cleanNick} присоединился`);
      }

      // Send live room state (with elapsed playback time) to the joining user
      callback?.({
        room: {
          id: room.id,
          users: room.users,
          messages: room.messages,
          hostId: room.hostId,
          videoUrl: room.videoUrl,
          videoType: room.videoType,
          useProxy: room.useProxy,
          p2p: room.p2p,
          playerState: getEffectivePlayerState(room),
        },
        isHost: room.hostId === cleanUserId,
      });
    });

    // Chat message
    socket.on('chat-message', ({ roomId, message }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;

      const text = String(message || '').trim().slice(0, 500);
      if (!text) return;

      const chatMsg = {
        id: uuidv4().slice(0, 8),
        userId,
        nickname: socket.data.nickname || 'Anon',
        text,
        timestamp: Date.now(),
      };

      room.messages.push(chatMsg);
      if (room.messages.length > 200) room.messages.shift();

      io.to(roomId).emit('chat-message', chatMsg);
    });

    // Player sync events (shared control — any user in the room)
    socket.on('player-play', ({ roomId, currentTime }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;

      const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
      room.lastControllerId = userId;
      room.playerState.playing = true;
      room.playerState.currentTime = safeTime;
      room.playerState.updatedAt = Date.now();
      socket.to(roomId).emit('player-play', { currentTime: safeTime });
    });

    socket.on('player-pause', ({ roomId, currentTime }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;

      const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
      room.lastControllerId = userId;
      room.playerState.playing = false;
      room.playerState.currentTime = safeTime;
      room.playerState.updatedAt = Date.now();
      socket.to(roomId).emit('player-pause', { currentTime: safeTime });

      // If someone explicitly pauses, cancel any ongoing buffering wait
      if (room.bufferingUsers.size > 0) {
        resolveBuffering(room, io, safeTime, false);
      }
    });

    socket.on('player-seek', ({ roomId, currentTime }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;

      const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
      room.lastControllerId = userId;
      room.playerState.currentTime = safeTime;
      room.playerState.updatedAt = Date.now();
      socket.to(roomId).emit('player-seek', { currentTime: safeTime });

      // Seeking cancels stale buffering waits
      if (room.bufferingUsers.size > 0) {
        resolveBuffering(room, io, safeTime, room.playerState.playing);
      }
    });

    // Periodic heartbeat from active controller (or host) to prevent drift and play/pause mismatch
    socket.on('player-heartbeat', ({ roomId, currentTime, playing }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;
      if (room.bufferingUsers.size > 0) return;

      const leaderId = room.lastControllerId || room.hostId;
      if (userId !== leaderId) return;

      const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
      room.playerState.currentTime = safeTime;
      room.playerState.playing = Boolean(playing);
      room.playerState.updatedAt = Date.now();

      socket.to(roomId).emit('sync-heartbeat', {
        currentTime: safeTime,
        playing: Boolean(playing),
      });
    });

    // Strict Sync (Buffering handling with safety timeout)
    socket.on('player-buffering', ({ roomId }) => {
      const ctx = requireRoomMember(socket, rooms, roomId);
      if (!ctx) return;
      const { room, userId } = ctx;

      // Snapshot current time before pausing for buffering
      const effective = getEffectivePlayerState(room);
      room.playerState.currentTime = effective.currentTime;
      room.playerState.updatedAt = Date.now();

      const user = room.users.find((u) => u.userId === userId);
      room.bufferingUsers.add(userId);

      // Refresh safety timeout so one stalled tab never freezes the whole room forever
      clearBufferingTimeout(room);
      room.bufferingTimeout = setTimeout(() => {
        if (room.bufferingUsers.size > 0) {
          resolveBuffering(room, io);
        }
      }, BUFFERING_TIMEOUT_MS);

      io.to(roomId).emit('buffering-started', {
        userId,
        nickname: user?.nickname,
      });
    });

    socket.on('player-ready', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.bufferingUsers.has(userId)) return;

      room.bufferingUsers.delete(userId);

      if (room.bufferingUsers.size === 0) {
        const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
        resolveBuffering(room, io, safeTime, room.playerState.playing);
      }
    });

    // Allow manual dismissal of buffering wait if a user stalls
    socket.on('cancel-buffering', ({ roomId }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.users.some((u) => u.userId === userId)) return;
      if (room.bufferingUsers.size > 0) {
        resolveBuffering(room, io);
      }
    });

    // Manual Sync Request
    socket.on('request-sync', ({ roomId }) => {
      const room = rooms.get(roomId);
      if (!room) return;

      const targetUserId = room.lastControllerId || room.hostId;
      const targetUserSocket = room.users.find((u) => u.userId === targetUserId);

      if (targetUserSocket && targetUserSocket.id) {
        io.to(targetUserSocket.id).emit('provide-sync-time');
      }
    });

    // Receiver of the manual sync time forwards it to everyone
    socket.on('sync-time-provided', ({ roomId, currentTime, playing }) => {
      const room = rooms.get(roomId);
      if (!room) return;

      const safeTime = sanitizeTime(currentTime, room.playerState.currentTime);
      room.playerState.currentTime = safeTime;
      if (typeof playing === 'boolean') {
        room.playerState.playing = playing;
      }
      room.playerState.updatedAt = Date.now();
      io.to(roomId).emit('force-sync', {
        currentTime: safeTime,
        playing: room.playerState.playing,
      });
    });

    // Host sets video URL
    socket.on('set-video', ({ roomId, url, type, useProxy = false, startTime = 0 }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || room.hostId !== userId) return;
      if (!isValidHttpUrl(url)) return;

      const safeType = ALLOWED_VIDEO_TYPES.has(type) ? type : 'mp4';
      const safeProxy = safeType !== 'youtube' && Boolean(useProxy);
      const safeStart = sanitizeTime(startTime, 0);

      clearBufferingTimeout(room);
      room.bufferingUsers.clear();
      if (room.p2p) {
        room.p2p = null;
        io.to(roomId).emit('p2p-stopped');
      }
      room.videoUrl = url.trim();
      room.videoType = safeType;
      room.useProxy = safeProxy;
      room.lastControllerId = userId;
      room.playerState = {
        playing: false,
        currentTime: safeStart,
        updatedAt: Date.now(),
      };

      io.to(roomId).emit('video-changed', {
        url: room.videoUrl,
        type: room.videoType,
        useProxy: room.useProxy,
        startTime: safeStart,
      });
    });

    // --- WebRTC P2P Streaming & Signaling ---

    socket.on('start-p2p', ({ roomId, mode, title }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || room.hostId !== userId) return;

      const safeMode = mode === 'screen' ? 'screen' : 'file';
      const safeTitle = String(title || (safeMode === 'screen' ? 'Трансляция экрана' : 'Локальный файл'))
        .trim()
        .slice(0, 120);

      clearBufferingTimeout(room);
      room.bufferingUsers.clear();
      room.videoUrl = null;
      room.videoType = 'p2p';
      room.useProxy = false;
      room.lastControllerId = userId;
      room.p2p = {
        active: true,
        mode: safeMode,
        title: safeTitle,
        hostSocketId: socket.id,
        hostUserId: userId,
      };
      room.playerState = {
        playing: true,
        currentTime: 0,
        updatedAt: Date.now(),
      };

      io.to(roomId).emit('p2p-started', room.p2p);
      addSystemMessage(room, io, `📡 Хост запустил P2P-поток: ${safeTitle}`);
    });

    socket.on('stop-p2p', ({ roomId }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || room.hostId !== userId) return;

      if (room.p2p) {
        room.p2p = null;
        if (room.videoType === 'p2p') room.videoType = null;
        io.to(roomId).emit('p2p-stopped');
        addSystemMessage(room, io, '📡 P2P-поток остановлен');
      }
    });

    // Viewer asks the P2P host to initiate a WebRTC offer
    socket.on('p2p-request-stream', ({ roomId }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.p2p?.active) return;
      if (!room.users.some((u) => u.userId === userId)) return;
      if (room.p2p.hostSocketId === socket.id) return;

      io.to(room.p2p.hostSocketId).emit('p2p-viewer-ready', {
        viewerSocketId: socket.id,
        viewerUserId: userId,
      });
    });

    // Relay SDP Offer / Answer / ICE Candidates strictly within the same room
    socket.on('p2p-offer', ({ roomId, targetSocketId, sdp }) => {
      const room = rooms.get(roomId);
      if (!room || !targetSocketId || !sdp) return;
      if (!room.users.some((u) => u.id === socket.id)) return;
      if (!room.users.some((u) => u.id === targetSocketId)) return;

      io.to(targetSocketId).emit('p2p-offer', {
        fromSocketId: socket.id,
        sdp,
      });
    });

    socket.on('p2p-answer', ({ roomId, targetSocketId, sdp }) => {
      const room = rooms.get(roomId);
      if (!room || !targetSocketId || !sdp) return;
      if (!room.users.some((u) => u.id === socket.id)) return;
      if (!room.users.some((u) => u.id === targetSocketId)) return;

      io.to(targetSocketId).emit('p2p-answer', {
        fromSocketId: socket.id,
        sdp,
      });
    });

    socket.on('p2p-ice-candidate', ({ roomId, targetSocketId, candidate }) => {
      const room = rooms.get(roomId);
      if (!room || !targetSocketId || !candidate) return;
      if (!room.users.some((u) => u.id === socket.id)) return;
      if (!room.users.some((u) => u.id === targetSocketId)) return;

      io.to(targetSocketId).emit('p2p-ice-candidate', {
        fromSocketId: socket.id,
        candidate,
      });
    });

    // Change nickname
    socket.on('change-nickname', ({ roomId, newNickname }, callback) => {
      const room = rooms.get(roomId);
      if (!room) return callback?.({ error: 'Комната не найдена' });

      const cleanNick = String(newNickname || '').trim().slice(0, 24);
      if (!cleanNick) return callback?.({ error: 'Пустой никнейм' });

      const userId = socket.data.userId;
      const user = room.users.find((u) => u.userId === userId);
      if (!user) return callback?.({ error: 'Пользователь не в комнате' });

      const oldNickname = user.nickname;
      user.nickname = cleanNick;
      socket.data.nickname = cleanNick;

      io.to(roomId).emit('nickname-changed', {
        userId,
        oldNickname,
        newNickname: cleanNick,
      });
      addSystemMessage(room, io, `${oldNickname} → ${cleanNick}`);
      callback?.({ success: true });
    });

    // Disconnect with grace period
    socket.on('disconnect', () => {
      const roomId = socket.data.roomId;
      const userId = socket.data.userId;
      if (!roomId || !userId) return;

      const timerKey = `${roomId}_${userId}`;

      const timer = setTimeout(() => {
        disconnectTimers.delete(timerKey);

        const room = rooms.get(roomId);
        if (!room) return;

        // Check if user is still in the room (didn't reconnect)
        const user = room.users.find((u) => u.userId === userId);
        if (!user || user.id !== socket.id) return; // Reconnected with different socket, ignore

        room.users = room.users.filter((u) => u.userId !== userId);
        const wasBuffering = room.bufferingUsers.delete(userId);

        if (room.users.length === 0) {
          clearBufferingTimeout(room);
          rooms.delete(roomId);
          return;
        }

        // Resolve buffering if the disconnecting user was the last one buffering
        if (wasBuffering && room.bufferingUsers.size === 0) {
          resolveBuffering(room, io);
        }

        // Clear lastControllerId if they left
        if (room.lastControllerId === userId) {
          room.lastControllerId = room.hostId;
        }

        // Transfer host if host left
        if (room.hostId === userId) {
          if (room.p2p) {
            room.p2p = null;
            if (room.videoType === 'p2p') room.videoType = null;
            io.to(roomId).emit('p2p-stopped');
          }
          room.hostId = room.users[0].userId;
          room.users[0].isHost = true;
          room.lastControllerId = room.hostId;
          io.to(roomId).emit('host-changed', {
            newHostId: room.hostId,
            newHostNickname: room.users[0].nickname,
          });
          addSystemMessage(room, io, `👑 ${room.users[0].nickname} теперь Хост`);
        }

        socket.to(roomId).emit('user-left', { userId, socketId: socket.id, nickname: user.nickname });
        addSystemMessage(room, io, `${user.nickname} вышел`);
      }, 5000); // 5 seconds grace period

      disconnectTimers.set(timerKey, timer);
    });
  });
}

module.exports = { setupSocketHandlers };
