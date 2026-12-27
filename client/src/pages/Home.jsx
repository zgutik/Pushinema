import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import socket from '../services/socket';

const NICKNAME_KEY = 'rave-nickname';

function Home() {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const savedNickname = localStorage.getItem(NICKNAME_KEY);

  const createRoom = () => {
    setCreating(true);

    if (!socket.connected) {
      socket.connect();
    }

    const doCreate = () => {
      clearTimeout(timeoutId);
      socket.emit('create-room', (response) => {
        if (response.roomId) {
          navigate(`/room/${response.roomId}`);
        }
        setCreating(false);
      });
    };

    const timeoutId = setTimeout(() => {
        setCreating(false);
        alert("Не удалось подключиться к серверу.");
        socket.off('connect', doCreate);
    }, 5000);

    if (socket.connected) {
      doCreate();
    } else {
      socket.once('connect', doCreate);
    }
  };

  return (
    <div 
      className="min-h-[100dvh] flex items-center justify-center relative overflow-hidden py-8"
      style={{
        backgroundImage: "url('/bg.jpg')",
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }}
    >
      <div className="absolute inset-0 bg-[#1a1b26]/70 backdrop-blur-sm z-0"></div>
      
      <div className="relative z-10 text-center max-w-lg w-full px-4 sm:px-6">
        <h1 className="text-4xl sm:text-6xl font-bold text-white mb-2 tracking-tight drop-shadow-lg">
          <span className="text-[#8ba4c4]">Pushin</span><span className="text-[#d4a0b0]">ema</span>
        </h1>
        <p className="text-[#8b9dc3]/80 mb-8 sm:mb-10 text-base sm:text-lg font-medium drop-shadow-md">
          Уютный совместный просмотр видео
        </p>
        
        <div className="bg-[#1a1b26]/80 p-6 sm:p-8 rounded-3xl shadow-2xl border border-[#3b4261] backdrop-blur-md">
          {savedNickname && (
            <p className="text-[#8b9dc3] mb-6 font-medium">
              С возвращением, <span className="text-[#d4a0b0]">{savedNickname}</span>!
            </p>
          )}
          <button
            onClick={createRoom}
            disabled={creating}
            className="w-full bg-gradient-to-r from-[#7aa2c7] to-[#8b9dc3] hover:from-[#8bb3d8] hover:to-[#9caed4] shadow-lg shadow-[#7aa2c7]/15 disabled:opacity-50 text-white font-bold py-3.5 sm:py-4 px-6 sm:px-8 rounded-2xl text-lg sm:text-xl transition-all transform hover:scale-105 active:scale-95 cursor-pointer disabled:cursor-wait"
          >
            {creating ? 'Создание уюта...' : 'Создать комнату'}
          </button>
          <p className="text-[#8b9dc3]/40 mt-5 sm:mt-6 text-xs sm:text-sm font-medium">
            Или вставьте ссылку на комнату в адресную строку
          </p>
        </div>
      </div>
    </div>
  );
}

export default Home;
