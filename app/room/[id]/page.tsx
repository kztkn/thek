"use client";

import { useEffect, useState, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import confetti from 'canvas-confetti';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export default function GameRoom() {
  const { id: roomId } = useParams();
  const router = useRouter();
  const CARD_LEN = 3;

  // --- 状態管理 ---
  const [myId, setMyId] = useState<string>("");
  const [roomStatus, setRoomStatus] = useState<"waiting" | "playing">("waiting");
  const [users, setUsers] = useState<any>({});
  const [isMaster, setIsMaster] = useState(false);
  const [myCard, setMyCard] = useState<number | null>(null);
  const [submittedCards, setSubmittedCards] = useState<Record<string, number>>({});
  const [usedCards, setUsedCards] = useState<number[]>([]);
  const [myScore, setMyScore] = useState(0);
  const [myName, setMyName] = useState<string>("");
  const [isNameSet, setIsNameSet] = useState(false);

  useEffect(() => {
    let id = localStorage.getItem("game_user_id");
    if (!id) {
      id = "user-" + Math.random().toString(36).substr(2, 9);
      localStorage.setItem("game_user_id", id);
    }
    setMyId(id);
  }, []);

  useEffect(() => {
    if (!roomId || !myId) return;

    // 1. ルームの初期状態を取得
    const fetchRoomAndMoves = async () => {
      // ルーム情報の取得
      const { data: roomData } = await supabase
        .from("rooms")
        .select("status")
        .eq("id", roomId)
        .single();

      if (roomData) {
        setRoomStatus(roomData.status as "waiting" | "playing");
      } else {
        // ルームが存在しない場合はトップへ
        router.push("/");
      }

      // すでに出されているカード情報の取得
      const { data: moveData } = await supabase
        .from("game_moves")
        .select("user_id, card_number")
        .eq("room_id", roomId);

      if (moveData) {
        const initialCards: Record<string, number> = {};
        moveData.forEach((m) => {
          initialCards[m.user_id] = m.card_number;
          if (m.user_id === myId) setMyCard(m.card_number);
        });
        setSubmittedCards(initialCards);
      }
    };

    fetchRoomAndMoves();

    // 2. リアルタイムチャンネルの設定
    const channel = supabase.channel(`room-${roomId}`, {
      config: { presence: { key: myId } },
    });
    channel
      // ユーザーの入退室監視
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState();
        console.log("現在の接続ユーザー一覧:", state);
        setUsers({ ...state });
        // 一番古いユーザーをマスターとする
        const userIds = Object.keys(state).sort();
        if (userIds.length > 0) {
          setIsMaster(userIds[0] === myId);
        }
      })
      // ルームステータス（待機中→進行中）の監視
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${roomId}` },
        (payload) => {
          const newStatus = payload.new.status;
          setRoomStatus(newStatus);

          setMyCard(null);
          setSubmittedCards({});
          console.log("カードがリセットされました");
        }
      )
      // カード提出の監視
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "game_moves", filter: `room_id=eq.${roomId}` },
        (payload) => {
          setSubmittedCards((prev) => ({
            ...prev,
            [payload.new.user_id]: payload.new.card_number,
          }));
        }
      )
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          console.log("チャンネル接続成功!");
          // 名前がセットされている場合のみ Presence を開始
          if (isNameSet) {
            await channel.track({
              online_at: new Date().toISOString(),
              display_name: myName,
              current_score: myScore
            });
          }
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [roomId, router, myId, isNameSet]);


  // --- アクション ---

  // ゲーム開始（マスターのみ）
  const handleStartGame = async () => {
    await supabase.from("rooms").update({ status: "playing" }).eq("id", roomId);
  };

  // カード選択
  const submitCard = async (num: number) => {
    if (myCard !== null || usedCards.includes(num)) return;
    // ローカルステートを先に更新（UIの反応を速くする）
    setMyCard(num);
    setUsedCards((prev) => [...prev, num]);

    const { error } = await supabase
      .from("game_moves")
      .insert([{ room_id: roomId, user_id: myId, card_number: num }]);

    if (error) {
      console.error("送信失敗:", error);
      // 失敗した場合は元に戻す
      setMyCard(null);
      setUsedCards((prev) => prev.filter(c => c !== num));
    }
  };

  // リセット
  const handleReset = async () => {
    // 1. 現在のラウンドのカードを消す
    await supabase.from("game_moves").delete().eq("room_id", roomId);

    if (usedCards.length >= CARD_LEN) {
      // 終了時はロビーへ TODO: 結果画面へ行きたい
      await supabase.from("rooms").update({ status: "waiting" }).eq("id", roomId);
    } else {
      // 【重要】playing のまま status を更新したと見せかけて合図を送る
      // room_id を更新対象に含むか、何か別のカラムを更新して UPDATE を発生させる
      await supabase.from("rooms").update({ status: "playing" }).eq("id", roomId);
    }

  };

  // --- 計算ロジック ---
  const userCount = Object.keys(users).length;
  const submittedCount = Object.keys(submittedCards).length;
  const isAllOut = userCount > 0 && submittedCount >= userCount;

  // 勝敗判定ロジック
  const getResults = () => {
    if (!isAllOut) return null;
    const entries = Object.entries(submittedCards);
    const maxVal = Math.max(...entries.map(([_, card]) => card));
    const winners = entries.filter(([_, card]) => card === maxVal).map(([uid]) => uid);
    return { maxVal, winners };
  };

  const results = getResults();
  const isGameFinished = usedCards.length >= CARD_LEN && isAllOut;

  useEffect(() => {
    // 全員がカードを出し終え、かつ自分が勝者に含まれている場合のみ加算
    if (isAllOut && results?.winners.includes(myId)) {
      const newScore = myScore + 1;
      setMyScore(newScore);

      // ★自分の最新スコアを全員に通知（Presenceの更新）
      const channel = supabase.channel(`room-${roomId}`);
      channel.track({
        online_at: new Date().toISOString(),
        display_name: myName,
        current_score: newScore
      });
    }
  }, [isAllOut]); // オープンした瞬間（isAllOutがtrueになった時）に1回だけ実行

  // 最終結果が出た瞬間にクラッカーを飛ばす
  useEffect(() => {
    if (isGameFinished) {
      // 1回目：中央から
      confetti({
        particleCount: 150,
        spread: 70,
        origin: { y: 0.6 }
      });

      // 2回目：左から（少し遅らせる）
      setTimeout(() => {
        confetti({
          particleCount: 100,
          angle: 60,
          spread: 55,
          origin: { x: 0 }
        });
      }, 250);

      // 3回目：右から（少し遅らせる）
      setTimeout(() => {
        confetti({
          particleCount: 100,
          angle: 120,
          spread: 55,
          origin: { x: 1 }
        });
      }, 400);
    }
  }, [isGameFinished]);


  // --- レンダリング ---
  if (!myId) {
    return <div className="flex items-center justify-center min-h-screen">Loading...</div>;
  }

  // 0. 名前入力画面
  if (!isNameSet) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-gray-50">
        <div className="bg-white p-10 rounded-3xl shadow-xl w-full max-w-md text-center">
          <h2 className="text-2xl font-black mb-6">プレイヤー名を入力</h2>
          <input
            type="text"
            value={myName}
            onChange={(e) => setMyName(e.target.value)}
            placeholder="なまえ"
            className="w-full p-4 border-2 border-gray-200 rounded-xl mb-6 text-center text-xl font-bold focus:border-blue-500 outline-none"
            maxLength={10}
          />
          <button
            onClick={() => myName.trim() && setIsNameSet(true)}
            className="w-full bg-blue-600 text-white py-4 rounded-xl font-bold text-xl hover:bg-blue-700"
          >
            ルームに入る
          </button>
        </div>
      </div>
    );
  }

  // 1. 待機画面
  if (roomStatus === "waiting") {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-gray-50">
        <div className="bg-white p-10 rounded-3xl shadow-xl text-center">
          <h2 className="text-sm font-bold text-blue-500 mb-2">WAITING LOBBY</h2>
          <h1 className="text-4xl font-black mb-6">ルーム: {roomId}</h1>
          <p className="text-xl mb-8">現在の参加者: <span className="font-bold text-blue-600">{userCount}</span> 名</p>

          {isMaster ? (
            <div className="space-y-4">
              <p className="text-gray-500">あなたはルームマスターです</p>
              <button
                onClick={handleStartGame}
                disabled={userCount < 2}
                className="bg-green-500 text-white px-12 py-4 rounded-full font-bold text-2xl hover:bg-green-600 transition disabled:bg-gray-300"
              >
                ゲームを開始する
              </button>
              {userCount < 2 && <p className="text-xs text-red-400">参加者が2名以上必要です</p>}
            </div>
          ) : (
            <div className="animate-pulse text-gray-400 font-medium">
              マスターが開始するのを待っています...
            </div>
          )}
        </div>
      </div>
    );
  }
  // 最終結果画面
  if (isGameFinished) {
    // Presenceから全員のスコアを取り出して配列にする
    const allPlayers = Object.entries(users).map(([uid, presence]: [string, any]) => ({
      uid,
      name: presence[0]?.display_name || "Guest",
      score: presence[0]?.current_score || 0,
    })).sort((a, b) => b.score - a.score); // スコア順に並び替え
    const isGrandWinner = allPlayers[0]?.uid === myId;
    return (
      <div className="fixed inset-0 bg-slate-900 z-50 flex flex-col items-center justify-center text-white p-6 overflow-y-auto">
        <div className="max-w-md w-full text-center space-y-8">
          <h2 className="text-yellow-400 font-bold tracking-widest animate-bounce">
            {isGrandWinner ? "🎉 YOU ARE THE CHAMPION! 🎉" : "GAME OVER"}
          </h2>
          <h1 className="text-5xl font-black italic text-yellow-400">結果発表～！</h1>

          <div className="space-y-4">
            {allPlayers.map((player, index) => (
              <div
                key={player.uid}
                className={`flex items-center justify-between p-6 rounded-2xl border-2 ${index === 0 ? "bg-yellow-500/20 border-yellow-500" : "bg-white/5 border-white/10"
                  }`}
              >
                <div className="flex items-center gap-4">
                  <span className="text-2xl font-bold w-8">
                    {index === 0 ? "👑" : `${index + 1}.`}
                  </span>
                  <span className="text-xl font-bold">{player.name}</span>
                  {player.uid === myId && <span className="text-xs bg-blue-500 px-2 py-0.5 rounded">YOU</span>}
                </div>
                <span className="text-3xl font-black">{player.score} <span className="text-sm">pts</span></span>
              </div>
            ))}
          </div>

          <button
            onClick={() => router.push("/")}
            className="mt-8 bg-white text-black px-12 py-4 rounded-full font-bold text-xl hover:bg-gray-200"
          >
            ロビーに戻る
          </button>
        </div>
      </div>
    );
  }

  // ゲーム進行画面
  return (
    <div className="p-8 max-w-4xl mx-auto text-center">
      <header className="mb-8">
        <h1 className="text-2xl font-bold text-gray-400">ROOM: {roomId}</h1>
        <div className="flex justify-center gap-12 mt-4">
          {/* スコア表示 */}
          <div className="bg-white px-6 py-2 rounded-2xl shadow-sm border border-gray-100">
            <p className="text-xs text-gray-400 font-bold uppercase">Your Score</p>
            <p className="text-4xl font-black text-blue-600">{myScore} <span className="text-sm">pts</span></p>
          </div>

          {/* 残りカード枚数 */}
          <div className="bg-white px-6 py-2 rounded-2xl shadow-sm border border-gray-100">
            <p className="text-xs text-gray-400 font-bold uppercase">Remaining</p>
            <p className="text-4xl font-black text-gray-800">{CARD_LEN - usedCards.length}</p>
          </div>
        </div>

        <div className="flex justify-center gap-4 mt-2">
          <span className="bg-blue-100 text-blue-700 px-3 py-1 rounded-full text-sm font-bold">参加: {userCount}名</span>
          <span className="bg-green-100 text-green-700 px-3 py-1 rounded-full text-sm font-bold">提出: {submittedCount}名</span>
        </div>
      </header>

      {/* 提出待ちフェーズ */}
      {!isAllOut && (
        <div className="space-y-8">
          <h2 className="text-3xl font-black">カードを選んでください</h2>
          <div className="grid grid-cols-4 md:grid-cols-7 gap-3">
            {Array.from({ length: CARD_LEN }, (_, i) => i + 1).map((num) => {
              const isUsed = usedCards.includes(num);
              if (isUsed) {
                return <div key={num} className="h-20 border-2 border-dashed border-gray-100" />;
              }
              return (
                <button
                  key={num}
                  onClick={() => submitCard(num)}
                  disabled={myCard !== null}
                  className={`h-20 flex items-center justify-center border-4 rounded-xl text-2xl font-black transition-all
                  ${myCard === num
                      ? "bg-blue-600 border-blue-800 text-white scale-95"
                      : "bg-white border-gray-200 hover:border-blue-400 text-gray-700"
                    } `}
                >
                  {num}
                </button>
              );
            }
            )}
          </div>
          <p className="text-gray-400">全員が選ぶと自動でオープンします</p>
        </div>
      )}

      {/* オープンフェーズ */}
      {isAllOut && results && (
        <div className="space-y-10 animate-in zoom-in duration-300">
          {/* 勝敗メッセージ */}
          <div className="py-4">
            {results.winners.includes(myId) ? (
              <div className="space-y-2">
                <h2 className="text-7xl font-black text-yellow-500 drop-shadow-lg animate-bounce">YOU WIN! 🏆</h2>
                {results.winners.length > 1 && <p className="text-yellow-600 font-bold">（引き分け勝利！）</p>}
              </div>
            ) : (
              <h2 className="text-6xl font-black text-gray-400 italic">LOSE...</h2>
            )}
          </div>

          <div className="flex flex-wrap gap-6 justify-center">
            {Object.entries(submittedCards).map(([uid, card]) => {
              // Presence(users) からそのIDの名前を探す。なければ ID を表示
              const displayName = users[uid]?.[0]?.display_name || "Guest";
              const isMe = uid === myId;
              const isWinner = results.winners.includes(uid);

              return (
                <div
                  key={uid}
                  className={`w-32 h-48 rounded-2xl shadow-2xl flex flex-col items-center justify-center relative transition-all duration-500 ${isWinner
                    ? "bg-white border-[10px] border-yellow-400 scale-110 z-10"
                    : "bg-gray-100 border-4 border-gray-300 opacity-60"
                    }`}
                >
                  {isWinner && (
                    <span className="absolute -top-8 text-4xl">👑</span>
                  )}
                  <span className={`absolute top-2 px-2 py-0.5 rounded text-[10px] font-bold truncate max-w-[90%] ${isMe ? "bg-blue-100 text-blue-600" : "text-gray-400"
                    }`}>
                    {isMe ? `${displayName} (YOU)` : displayName}
                  </span>
                  <span className={`text-6xl font-black ${isWinner ? "text-black" : "text-gray-400"}`}>
                    {card}
                  </span>
                </div>
              );
            })}
          </div>

          {isMaster && (
            <button
              onClick={handleReset}
              className="bg-black text-white px-10 py-3 rounded-full font-bold hover:bg-gray-800 transition"
            >
              次のラウンドへ
            </button>
          )}
        </div>
      )}
    </div>
  );
}