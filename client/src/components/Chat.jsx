import { useState, useRef, useEffect } from 'react';
import socket from '../services/socket';
import EmojiPicker from 'emoji-picker-react';
import { UserPlus } from 'lucide-react';

function Chat({ roomId, nickname, users, isHost, userId, isConnected = true, onChangeNickname, initialMessages = [], onInviteClick }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [editingNickname, setEditingNickname] = useState(false);
  const [newNickname, setNewNickname] = useState(nickname);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const messagesEndRef = useRef(null);
  const emojiPickerRef = useRef(null);
  const emojiButtonRef = useRef(null);

  useEffect(() => {
    if (!initialMessages || initialMessages.length === 0) return;
    setMessages((prev) => {
      const seen = new Set(initialMessages.map((m) => m.id));
      const extras = prev.filter((m) => !seen.has(m.id));
      return [...initialMessages, ...extras];
    });
  }, [initialMessages]);

  // Close emoji picker when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target) && emojiButtonRef.current && !emojiButtonRef.current.contains(e.target)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showEmojiPicker]);

  // Update local nickname state when prop changes
  useEffect(() => {
    setNewNickname(nickname);
  }, [nickname]);

  // Listen for chat messages (deduplicated by id)
  useEffect(() => {
    const onMessage = (msg) => {
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    };

    socket.on('chat-message', onMessage);

    return () => {
      socket.off('chat-message', onMessage);
    };
  }, []);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = () => {
    const text = input.trim();
    if (!text) return;
    socket.emit('chat-message', { roomId, message: text });
    setInput('');
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleNicknameSubmit = () => {
    const trimmed = newNickname.trim();
    if (!trimmed || trimmed === nickname) {
      setEditingNickname(false);
      setNewNickname(nickname);
      return;
    }
    onChangeNickname(trimmed);
    setEditingNickname(false);
  };

  const formatTime = (ts) => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return (
    <div className="w-full lg:w-80 xl:w-96 flex-1 lg:flex-none min-h-0 bg-[#16161e] border-t lg:border-t-0 lg:border-l border-[#2a2e42] flex flex-col shrink-0 shadow-[-10px_0_30px_-15px_rgba(0,0,0,0.5)]">
      {/* Header */}
      <div className="p-3 sm:p-4 border-b border-[#2a2e42] shrink-0 bg-[#1a1b26]">
        <div className="flex items-center justify-between mb-2 sm:mb-3">
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-lg sm:text-xl text-[#c8d6e5]">Чат</h3>
            <span
              className={`w-2 h-2 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`}
              title={isConnected ? 'Подключено к серверу' : 'Переподключение...'}
            />
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <span className="text-xs text-[#8b9dc3]/60 tabular-nums bg-[#1a1b26] px-2 py-1 rounded-full border border-[#2a2e42]">
              {isConnected ? `${users.length} онлайн` : 'Переподкл...'}
            </span>
            <button
              onClick={onInviteClick}
              className="w-8 h-8 flex items-center justify-center rounded-full bg-[#7aa2c7] hover:bg-[#8bb3d8] text-white transition-all shadow-lg shadow-[#7aa2c7]/15 hover:scale-110 active:scale-95 cursor-pointer"
              title="Пригласить"
            >
              <UserPlus size={16} />
            </button>
          </div>
        </div>

        {/* Nickname display / edit */}
        <div className="flex items-center gap-2 mb-2 sm:mb-3 bg-[#16161e] p-2 rounded-xl border border-[#2a2e42]">
          {editingNickname ? (
            <div className="flex gap-1 flex-1 items-center">
              <input
                type="text"
                value={newNickname}
                onChange={(e) => setNewNickname(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleNicknameSubmit();
                  if (e.key === 'Escape') {
                    setEditingNickname(false);
                    setNewNickname(nickname);
                  }
                }}
                autoFocus
                maxLength={20}
                className="flex-1 bg-[#1a1b26] text-white text-xs border border-[#3b4261] rounded-lg px-2 py-1.5 focus:outline-none focus:border-[#8ba4c4]"
              />
              <button
                onClick={handleNicknameSubmit}
                className="text-sm text-green-400 hover:text-green-300 cursor-pointer font-bold px-1"
              >
                ✓
              </button>
              <button
                onClick={() => {
                  setEditingNickname(false);
                  setNewNickname(nickname);
                }}
                className="text-sm text-red-400 hover:text-red-300 cursor-pointer font-bold px-1"
              >
                ✕
              </button>
            </div>
          ) : (
            <>
              <span className="text-sm text-[#c8d6e5] flex-1 truncate font-medium flex items-center gap-1.5">
                {isHost && (
                  <div className="w-5 h-5 rounded-full overflow-hidden flex items-center justify-center shadow-sm">
                    <img src="/host.jpg" alt="Host" className="w-7 h-7 max-w-none object-cover" />
                  </div>
                )}
                {nickname}
              </span>
              <button
                onClick={() => setEditingNickname(true)}
                className="hover:scale-110 active:scale-95 transition-transform cursor-pointer shrink-0 w-6 h-6 rounded-full overflow-hidden flex items-center justify-center"
                title="Сменить никнейм"
              >
                <img src="/edit.jpg" alt="Edit" className="w-8 h-8 max-w-none object-cover" />
              </button>
            </>
          )}
        </div>

        {/* Online users */}
        <div className="flex flex-wrap gap-1.5 max-h-14 overflow-y-auto">
          {users.map((user) => (
            <span
              key={user.userId || user.id}
              className={`text-[11px] px-2.5 py-1 rounded-full truncate max-w-[120px] font-medium flex items-center gap-1 ${
                user.isHost
                  ? 'bg-gradient-to-r from-[#d4a0b0]/15 to-[#b49cc8]/15 text-[#d4a0b0] border border-[#d4a0b0]/20 shadow-sm'
                  : 'bg-[#1a1b26] text-[#8b9dc3]/60 border border-[#2a2e42]'
              }`}
            >
              {user.isHost && (
                <div className="w-3.5 h-3.5 rounded-full overflow-hidden flex items-center justify-center">
                  <img src="/host.jpg" alt="Host" className="w-5 h-5 max-w-none object-cover" />
                </div>
              )}
              {user.nickname}
            </span>
          ))}
        </div>
      </div>

      {/* Messages */}
      <div 
        className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0 relative"
        style={{
          backgroundImage: "url('/chat_bg.jpg')",
          backgroundSize: '150px',
          backgroundRepeat: 'repeat',
          backgroundBlendMode: 'overlay',
          backgroundColor: '#16161e'
        }}
      >
        <div className="absolute inset-0 bg-[#16161e]/70 z-0 pointer-events-none"></div>
        <div className="relative z-10">
          {messages.length === 0 && (
            <div className="text-center mt-10">
              <p className="text-[#8b9dc3]/30 text-sm font-bold">Напишите что-нибудь милое! 🌸</p>
            </div>
          )}
          {messages.map((msg) =>
            msg.system ? (
              <div key={msg.id} className="text-center py-2">
                <span className="text-[11px] text-[#d4a0b0]/40 bg-[#d4a0b0]/5 px-3 py-1 rounded-full font-medium">{msg.text}</span>
              </div>
            ) : (
              <div key={msg.id} className={`group flex flex-col ${msg.userId === userId ? 'items-end' : 'items-start'}`}>
                <div className={`flex items-baseline gap-2 mb-1 ${msg.userId === userId ? 'flex-row-reverse' : ''}`}>
                  <span className={`text-[11px] font-bold shrink-0 ${msg.userId === userId ? 'text-[#8ba4c4]' : 'text-[#d4a0b0]'}`}>
                    {msg.nickname}
                  </span>
                  <span className="text-[9px] text-[#8b9dc3]/30 opacity-0 group-hover:opacity-100 transition-opacity font-medium">
                    {formatTime(msg.timestamp)}
                  </span>
                </div>
                <div className={`px-3.5 py-2 text-[13px] text-white break-words rounded-2xl max-w-[85%] shadow-md ${
                  msg.userId === userId 
                    ? 'bg-gradient-to-br from-[#7aa2c7] to-[#8b9dc3] rounded-tr-sm' 
                    : 'bg-[#24283b] rounded-tl-sm border border-[#2a2e42]'
                }`}>
                  {msg.text}
                </div>
              </div>
            )
          )}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Message input */}
      <div className="p-3 border-t border-[#2a2e42] shrink-0 relative bg-[#16161e]">
        {showEmojiPicker && (
          <div ref={emojiPickerRef} className="absolute bottom-[70px] right-3 left-3 sm:left-auto z-50 shadow-2xl rounded-2xl overflow-hidden border border-[#3b4261]">
            <EmojiPicker 
              onEmojiClick={(emojiObject) => setInput(prev => prev + emojiObject.emoji)} 
              theme="dark" 
              autoFocusSearch={false}
              searchDisabled={true}
              previewConfig={{ showPreview: false }}
              height={300}
              width="100%"
            />
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="flex items-center gap-2 bg-[#1a1b26] p-1.5 rounded-2xl border border-[#2a2e42] focus-within:border-[#7aa2c7]/40 transition-colors"
        >
          <button
            type="button"
            ref={emojiButtonRef}
            onClick={() => setShowEmojiPicker(!showEmojiPicker)}
            className="w-8 h-8 rounded-xl overflow-hidden flex items-center justify-center transition-transform hover:scale-110 active:scale-95 cursor-pointer ml-1 shadow-sm"
            title="Эмодзи"
          >
            <img src="/emoji.jpg" alt="Emoji" className="w-10 h-10 max-w-none object-cover" />
          </button>
          <input
            type="text"
            placeholder="Сообщение..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            enterKeyHint="send"
            maxLength={500}
            className="chat-input flex-1 bg-transparent text-base sm:text-sm px-1 py-2 focus:outline-none min-w-0 font-bold"
            style={{ color: '#ffffff', WebkitTextFillColor: '#ffffff' }}
          />
          <style>{`
            .chat-input::placeholder { color: rgba(139, 157, 195, 0.12) !important; -webkit-text-fill-color: rgba(139, 157, 195, 0.12) !important; }
          `}</style>
          <button
            type="submit"
            disabled={!input.trim()}
            className="w-10 h-10 flex items-center justify-center rounded-xl overflow-hidden hover:bg-sky-500/10 disabled:hover:bg-transparent disabled:opacity-30 transition-all cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            <img src="/send.jpg" alt="Send" className="w-12 h-12 max-w-none object-cover shadow-sm hover:scale-110 active:scale-95 transition-transform" />
          </button>
        </form>
      </div>
    </div>
  );
}

export default Chat;
