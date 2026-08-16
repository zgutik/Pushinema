const { v4: uuidv4 } = require('uuid');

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
        users: [],
        messages: [],
        videoUrl: null,
        videoType: null, // 'url' | 'hls' | 'p2p'
        playerState: {
          playing: false,
          currentTime: 0,
        },
      });
      callback({ roomId });
    });

    // Join an existing room
    socket.on('join-room', ({ roomId, nickname, userId }, callback) => {
      const room = rooms.get(roomId);
      if (!room) {
        return callback({ error: 'Room not found' });
      }

      socket.join(roomId);
      socket.data.roomId = roomId;
      socket.data.nickname = nickname;
      socket.data.userId = userId;

      const timerKey = `${roomId}_${userId}`;
      if (disconnectTimers.has(timerKey)) {
        clearTimeout(disconnectTimers.get(timerKey));
        disconnectTimers.delete(timerKey);
      }

      let user = room.users.find(u => u.userId === userId);
      
      if (user) {
        // Reconnecting
        user.id = socket.id;
        user.nickname = nickname;
      } else {
        // New user
        if (room.users.length === 0 && !room.hostId) {
          room.hostId = userId;
        }

        user = {
          id: socket.id,
          userId,
          nickname,
          isHost: room.hostId === userId,
        };
        room.users.push(user);
        
        socket.to(roomId).emit('user-joined', user);
        addSystemMessage(room, io, `${nickname} присоединился`);
      }

      // Send room state to the joining user
      callback({
        room: {
          id: room.id,
          users: room.users,
          messages: room.messages,
          hostId: room.hostId,
          videoUrl: room.videoUrl,
          videoType: room.videoType,
          playerState: room.playerState,
        },
        isHost: room.hostId === userId,
      });
    });

    // Chat message
    socket.on('chat-message', ({ roomId, message }) => {
      const room = rooms.get(roomId);
      if (!room) return;

      const chatMsg = {
        id: uuidv4().slice(0, 8),
        userId: socket.data.userId,
        nickname: socket.data.nickname || 'Anon',
        text: message,
        timestamp: Date.now(),
      };

      room.messages.push(chatMsg);
      if (room.messages.length > 200) room.messages.shift();

      io.to(roomId).emit('chat-message', chatMsg);
    });

    // Player sync events (shared control — any user in the room)
    socket.on('player-play', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.users.some((u) => u.userId === userId)) return;

      room.lastControllerId = userId;
      room.playerState.playing = true;
      room.playerState.currentTime = currentTime;
      socket.to(roomId).emit('player-play', { currentTime });
    });

    socket.on('player-pause', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.users.some((u) => u.userId === userId)) return;

      room.playerState.playing = false;
      room.playerState.currentTime = currentTime;
      socket.to(roomId).emit('player-pause', { currentTime });

      // If someone explicitly pauses, cancel any ongoing buffering wait
      if (room.bufferingUsers.size > 0) {
        room.bufferingUsers.clear();
        io.to(roomId).emit('buffering-resolved', { currentTime, playing: false });
      }
    });

    socket.on('player-seek', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.users.some((u) => u.userId === userId)) return;

      room.lastControllerId = userId;
      room.playerState.currentTime = currentTime;
      socket.to(roomId).emit('player-seek', { currentTime });

      // If someone seeks, it might resolve buffering for others or restart it
      if (room.bufferingUsers.size > 0) {
        room.bufferingUsers.clear();
        io.to(roomId).emit('buffering-resolved', { currentTime, playing: room.playerState.playing });
      }
    });

    // Strict Sync (Buffering handling)
    socket.on('player-buffering', ({ roomId }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || !room.users.some((u) => u.userId === userId)) return;

      const user = room.users.find(u => u.userId === userId);
      room.bufferingUsers.add(userId);

      // Tell everyone to pause and show waiting overlay
      io.to(roomId).emit('buffering-started', { 
        userId, 
        nickname: user?.nickname 
      });
    });

    socket.on('player-ready', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room) return;

      room.bufferingUsers.delete(userId);

      // If everyone is ready, resume playback!
      if (room.bufferingUsers.size === 0) {
        io.to(roomId).emit('buffering-resolved', { 
          currentTime, 
          playing: room.playerState.playing 
        });
      }
    });

    // Manual Sync Request
    socket.on('request-sync', ({ roomId }) => {
      const room = rooms.get(roomId);
      if (!room) return;

      // Ask the last controller (or host) for their current time
      const targetUserId = room.lastControllerId || room.hostId;
      const targetUserSocket = room.users.find(u => u.userId === targetUserId);
      
      if (targetUserSocket && targetUserSocket.id) {
        io.to(targetUserSocket.id).emit('provide-sync-time');
      }
    });

    // Receiver of the manual sync time forwards it to everyone
    socket.on('sync-time-provided', ({ roomId, currentTime }) => {
      const room = rooms.get(roomId);
      if (!room) return;
      
      // Force sync everyone
      room.playerState.currentTime = currentTime;
      io.to(roomId).emit('force-sync', { currentTime });
    });

    // Host sets video URL
    socket.on('set-video', ({ roomId, url, type }) => {
      const room = rooms.get(roomId);
      const userId = socket.data.userId;
      if (!room || room.hostId !== userId) return;

      room.videoUrl = url;
      room.videoType = type;
      room.playerState = { playing: false, currentTime: 0 };

      io.to(roomId).emit('video-changed', { url, type });
    });

    // Change nickname
    socket.on('change-nickname', ({ roomId, newNickname }, callback) => {
      const room = rooms.get(roomId);
      if (!room) return callback?.({ error: 'Room not found' });

      const userId = socket.data.userId;
      const user = room.users.find((u) => u.userId === userId);
      if (!user) return callback?.({ error: 'User not in room' });

      const oldNickname = user.nickname;
      user.nickname = newNickname;
      socket.data.nickname = newNickname;

      io.to(roomId).emit('nickname-changed', {
        userId,
        oldNickname,
        newNickname,
      });
      addSystemMessage(room, io, `${oldNickname} → ${newNickname}`);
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
        room.bufferingUsers.delete(userId);

        // Resolve buffering if the disconnecting user was the last one buffering
        if (room.bufferingUsers.size === 0 && room.users.length > 0) {
          io.to(roomId).emit('buffering-resolved', { 
            currentTime: room.playerState.currentTime, 
            playing: room.playerState.playing 
          });
        }

        if (room.users.length === 0) {
          rooms.delete(roomId);
          return;
        }

        // Transfer host if host left
        if (room.hostId === userId) {
          room.hostId = room.users[0].userId;
          room.users[0].isHost = true;
          io.to(roomId).emit('host-changed', { newHostId: room.hostId, newHostNickname: room.users[0].nickname });
          addSystemMessage(room, io, `👑 ${room.users[0].nickname} теперь Хост`);
        }

        socket.to(roomId).emit('user-left', { userId, nickname: user.nickname });
        addSystemMessage(room, io, `${user.nickname} вышел`);
      }, 5000); // 5 seconds grace period

      disconnectTimers.set(timerKey, timer);
    });
  });
}

module.exports = { setupSocketHandlers };
