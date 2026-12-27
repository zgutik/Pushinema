import { useEffect, useState, useRef } from 'react';
import socket from '../services/socket';

function DanmakuOverlay({ isFullscreen }) {
  const [messages, setMessages] = useState([]);
  
  const lastAuthor = useRef(null);
  const lastMsgTime = useRef(0);
  const lastAuthorTime = useRef(0);
  const timersRef = useRef(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const onChatMessage = (msg) => {
      if (!msg || msg.system || !msg.text) return;
      const now = Date.now();
      
      // Author grouping logic
      let showNickname = true;
      if (lastAuthor.current === msg.nickname && (now - lastAuthorTime.current) < 8000) {
        showNickname = false;
      }
      lastAuthor.current = msg.nickname;
      lastAuthorTime.current = now;

      // Prevent overlapping by adding delay if messages arrive too fast
      let delayMs = 0;
      let targetTime = Math.max(now, lastMsgTime.current + 2500);
      delayMs = targetTime - now;
      lastMsgTime.current = targetTime;

      const newMessage = {
        ...msg,
        id: Date.now() + Math.random().toString(36).substring(7),
        showNickname,
        delayMs,
        top: '20px',
      };

      setMessages((prev) => [...prev, newMessage]);

      // Remove the message after animation completes (delay + 16 seconds)
      const timer = setTimeout(() => {
        setMessages((prev) => prev.filter((m) => m.id !== newMessage.id));
        timersRef.current.delete(newMessage.id);
      }, delayMs + 16000);
      timersRef.current.set(newMessage.id, timer);
    };

    socket.on('chat-message', onChatMessage);
    return () => socket.off('chat-message', onChatMessage);
  }, []);

  if (!isFullscreen) return null;

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden z-10">
      {messages.map((msg) => (
        <div
          key={msg.id}
          className="absolute whitespace-nowrap text-white/80 font-bold text-base sm:text-2xl px-2 py-1 flex gap-2 items-center"
          style={{
            top: msg.top,
            left: '100%',
            textShadow: '2px 2px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000',
            animation: 'danmaku-slide 16s linear forwards',
            animationDelay: `${msg.delayMs}ms`,
          }}
        >
          {msg.showNickname && msg.nickname && (
            <span>@{msg.nickname}:</span>
          )}
          <span>{msg.text}</span>
        </div>
      ))}
    </div>
  );
}

export default DanmakuOverlay;
