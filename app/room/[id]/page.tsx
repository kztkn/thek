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
  const CARD_LEN = 13;
  const getCardDisplay = (num: number) => {
    if (num === 1) return <span className="text-red-500">A</span>;
    if (num === 11) return <span className="text-green-500">J</span>;
    if (num === 12) return <span className="text-pink-500">Q</span>;
    if (num === 13) return <span className="text-blue-500">K</span>;
    return num.toString();
  };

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
  const [showRules, setShowRules] = useState(false);
  const [carryOver, setCarryOver] = useState(0);
  // コンポーネント内の状態管理（State）に追加
  const [lastDiscardMap, setLastDiscardMap] = useState<Record<string, number>>({});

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
        setUsers({ ...state });

        const allPresences: any[] = Object.values(state).flat();
        if (allPresences.length > 0) {
          // 最新の online_at を持っている人の carry_over を採用するのが最も安全
          const latest = allPresences.reduce((prev, current) =>
            (prev.online_at > current.online_at) ? prev : current
          );
          if (latest.carry_over !== undefined) {
            setCarryOver(latest.carry_over);
          }
          // ★ 4の効果：discard_map が存在し、かつ中身がある場合
          if (latest.discard_map && Object.keys(latest.discard_map).length > 0) {
            const myDiscardedCard = latest.discard_map[myId];
            if (myDiscardedCard) {
              setUsedCards((prev) => {
                if (!prev.includes(myDiscardedCard)) {
                  return [...prev, myDiscardedCard];

                }
                return prev;
              });
              // 演出用に保存
              setLastDiscardMap(latest.discard_map);
            }
          }
        }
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

  const getResults = () => {
    if (!isAllOut) return null;
    // 引数 moves として submittedCards を渡す
    const { winners, winningCard, hasFour, isDraw } = calculateWinner(submittedCards);
    return {
      winners,
      winningCard,
      hasFour,
      isDraw
    };
  };

  const calculateWinner = (moves: Record<string, number>) => {
    const cardValues = Object.values(moves);
    const uids = Object.keys(moves);

    // 1. 特殊カードの存在チェック
    const hasOne = cardValues.includes(1);
    const hasHigh = cardValues.some(v => v >= 11);
    const hasMiddle = cardValues.some(v => v >= 2 && v <= 10);
    const hasNine = cardValues.includes(9);
    const hasEight = cardValues.includes(8);
    const hasFour = cardValues.includes(4);

    // 2. 勝敗ロジックの分岐
    let winningCard: number;

    if (hasOne && hasHigh && !hasMiddle) {
      // 【ルール1】下剋上
      winningCard = 1;
    } else if (hasNine) {
      // 【ルール2】2番目が勝ち
      const sorted = [...new Set(cardValues)].sort((a, b) => b - a);
      winningCard = sorted[1] || sorted[0]; // 2番目がなければ1番目
    } else {
      // 通常ルール
      winningCard = Math.max(...cardValues);
    }

    const winnerIds = uids.filter(uid => moves[uid] === winningCard);
    //  勝者が2人以上いたら引き分けフラグを立てる or 8がいる場合
    const isDraw = winnerIds.length > 1 || hasEight;

    // 3. 特殊効果のフラグを返す（4や8の処理用）
    return {
      winners: isDraw ? [] : winnerIds,
      winningCard,
      hasFour,
      isDraw
    };
  };

  const results = getResults();
  const isGameFinished = usedCards.length >= CARD_LEN && isAllOut;

  useEffect(() => {
    if (!isAllOut || !results) return;

    // 1. デスカード(4)が出た場合、マスターが代表して破棄カードを決定
    let currentDiscardMap: Record<string, number> = {};
    if (results.hasFour && isMaster) {
      Object.keys(users).forEach((uid) => {
        const currentUsed = [...usedCards, ...Object.values(submittedCards)];
        const available = Array.from({ length: CARD_LEN }, (_, i) => i + 1)
          .filter(num => !currentUsed.includes(num));

        if (available.length > 0) {
          const randomIndex = Math.floor(Math.random() * available.length);
          currentDiscardMap[uid] = available[randomIndex];
        }
      });
    }

    // --- 2. スコア計算とPresence更新 ---
    // A. 引き分け（または8が出た）場合
    if (results.isDraw) {
      if (isMaster) {
        // スコアは変えず、持ち越しを+1して通知（4のマップもあれば含める）
        updatePresence(myScore, carryOver + 1, currentDiscardMap);
      }
    } else if (results.winners.length === 1) {
      const winnerId = results.winners[0];
      if (winnerId === myId) {
        const pointToGet = 1 + carryOver;
        const newScore = myScore + pointToGet;
        setMyScore(newScore);
        updatePresence(newScore, 0, currentDiscardMap);
      }
      // 自分が勝者ではなく、マスターかつ4が出ている場合
      // (勝者がPresenceを更新するが、4の破棄マップを確実に送るためにマスターがバックアップ)
      else if (isMaster && results.hasFour) {
        updatePresence(myScore, carryOver, currentDiscardMap);
      }
    }

  }, [isAllOut]);

  // Presenceと持ち越し分を一気に更新するヘルパー関数
  const updatePresence = async (newScore: number, newCarryOver: number, discardMap: Record<string, number>) => {
    const channel = supabase.channel(`room-${roomId}`);
    await channel.track({
      online_at: new Date().toISOString(),
      display_name: myName,
      current_score: newScore,
      carry_over: newCarryOver, // ★ 持ち越し分を共有データに乗せる
      discard_map: discardMap
    });
    setCarryOver(newCarryOver); // 自分のローカルStateも更新
  };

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
          {carryOver > 0 && (
            <div className="flex flex-col items-center animate-bounce">
              <div className="bg-red-600 text-white text-xs font-black px-3 py-1 rounded-full uppercase tracking-widest shadow-lg">
                High Stakes
              </div>
              <div className="text-4xl font-black text-red-600">
                {1 + carryOver} <span className="text-lg">PTS</span>
              </div>
            </div>
          )}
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
              // 数字を表示用の文字に変換するヘルパー
              const isUsed = usedCards.includes(num);
              const isSelected = myCard === num;
              if (isUsed) {
                return <div key={num} className="h-20 border-2 border-dashed border-gray-100" />;
              }
              return (
                <button
                  key={num}
                  onClick={() => submitCard(num)}
                  disabled={myCard !== null}
                  className={`h-20 flex items-center justify-center border-4 rounded-xl text-2xl font-black transition-all
                  ${isSelected ? "bg-blue-600 text-white border-blue-600 scale-110 shadow-lg" : ""}
                  ${isUsed ? "bg-gray-200 text-gray-400 border-gray-200 cursor-not-allowed" : "bg-white border-gray-300 hover:border-blue-500 hover:text-blue-500"}`}>
                  {getCardDisplay(num)}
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
            {/* 最優先：isDraw フラグが立っているかチェック */}
            {results.isDraw ? (
              <div className="space-y-2">
                <h2 className="text-6xl font-black text-red-500 drop-shadow-lg animate-pulse">
                  {Object.values(submittedCards).includes(8) ? "8切り!!" : "DRAW"}
                </h2>
              </div>
            ) : results.winners.includes(myId) && results.winners.length == 1 ? (
              <div className="space-y-2">
                <h2 className="text-6xl font-black text-yellow-500 drop-shadow-lg animate-bounce">YOU WIN! 🏆</h2>
              </div>
            ) : (<h2 className="text-6xl font-black text-gray-400 italic">LOSE...</h2>)
            }
          </div>

          {results.hasFour && (
            <div className="mt-4 p-4 bg-black text-white rounded-xl animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]">
              <h3 className="text-xl font-bold text-red-500">💀 DEATH CARD ACTIVATED 💀</h3>
              <p className="text-sm opacity-80">4が出たので全員の手札から1枚が焼失した...</p>
              {lastDiscardMap[myId] && (
                <p className="text-lg font-bold mt-2">
                  あなたは <span className="text-red-500 text-2xl">{getCardDisplay(lastDiscardMap[myId])}</span> を失った！
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-6 justify-center">
            {Object.entries(submittedCards)
              .sort(([idA], [idB]) => {
                if (idA === myId) return -1; // 自分が A なら前へ
                if (idB === myId) return 1;  // 自分が B なら後ろへ
                return idA.localeCompare(idB); // それ以外はID順
              })
              .map(([uid, card]) => {
                const displayName = users[uid]?.[0]?.display_name || "Guest";
                const isMe = uid === myId;
                const isWinner = results.winners.includes(uid);

                return (
                  <div
                    key={uid}
                    className={`w-32 h-48 rounded-2xl shadow-2xl flex flex-col items-center justify-center relative transition-all duration-500 ${isWinner && !results.isDraw
                      ? "bg-white border-[10px] border-yellow-400 scale-110 z-10"
                      : "bg-gray-100 border-4 border-gray-300 opacity-60"
                      }`}
                  >
                    {isWinner && !results.isDraw && (
                      <span className="absolute -top-8 text-4xl">👑</span>
                    )}
                    <span className={`absolute top-2 px-2 py-0.5 rounded text-[10px] font-bold truncate max-w-[90%] ${isMe ? "bg-blue-100 text-blue-600" : "text-gray-400"
                      }`}>
                      {isMe ? `${displayName} (YOU)` : displayName}
                    </span>
                    <span className={`text-6xl font-black ${isWinner ? "text-black" : "text-gray-400"}`}>
                      {getCardDisplay(card)}
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      )
      }



      {/* フッター（ボタン）エリア：ここを「予約席」にする */}
      <footer className="h-24 flex items-center justify-center shrink-0">
        {isAllOut && isMaster ? (
          <button
            onClick={handleReset}
            className="bg-black text-white px-10 py-3 rounded-full font-bold hover:bg-gray-800 transition shadow-xl"
          >
            次のラウンドへ
          </button>
        ) : (
          // ボタンがない時も同じ高さの空要素を置いておく
          <div className="h-[52px]" />
        )}
      </footer>

      <div className="mb-6">
        <button
          onClick={() => setShowRules(!showRules)}
          className="text-sm font-bold text-blue-500 flex items-center gap-1 mx-auto"
        >
          {showRules ? "▲ ルールを閉じる" : "▼ 特殊ルールを確認する"}
        </button>

        {showRules && (
          <div className="mt-4 p-4 bg-blue-50 rounded-2xl text-left text-sm space-y-2 border border-blue-100 animate-in fade-in slide-in-from-top-2">
            <p>🔴 <strong>(A):</strong> J,Q,Kがいる時、2〜10がいなければ勝利</p>
            <p>💀 <strong>(4):</strong> 全員ランダムで1枚カードを失う</p>
            <p>♾️ <strong>(8):</strong> この回の結果はすべて無効となり次のラウンドの勝者にポイントは持ち越される</p>
            <p>🟡 <strong>(9):</strong> 2番目に強いカードが勝利</p>
          </div>
        )}
      </div>
    </div >
  );
}