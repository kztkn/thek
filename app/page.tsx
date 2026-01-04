"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export default function Lobby() {
    const [activeRooms, setActiveRooms] = useState<string[]>([]);
    const router = useRouter();

    // 存在するルーム一覧を取得
    useEffect(() => {
        const fetchRooms = async () => {
            const { data } = await supabase.from("rooms").select("id").eq("status", "waiting");
            if (data) setActiveRooms(data.map(r => r.id));
        };
        fetchRooms();
    }, []);

    // 新規ルーム作成（6桁ランダム）
    const createRoom = async () => {
        const newId = Math.floor(100000 + Math.random() * 9000).toString();
        const { error } = await supabase.from("rooms").insert([{ id: newId }]);
        if (!error) router.push(`/room/${newId}`);
    };

    const joinRoom = (id: string) => {
        router.push(`/room/${id}`);
    };

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-gray-50 p-4">
            <h1 className="text-4xl font-black mb-8">THE K</h1>

            <button
                onClick={createRoom}
                className="bg-blue-600 text-white px-8 py-4 rounded-2xl font-bold text-xl mb-12 hover:bg-blue-700 transition"
            >
                新しいルームを作る
            </button>

            <div className="w-full max-w-md">
                <h2 className="text-lg font-bold mb-4 text-gray-500">参加可能なルーム</h2>
                <div className="grid grid-cols-2 gap-4">
                    {activeRooms.map(id => (
                        <button
                            key={id}
                            onClick={() => joinRoom(id)}
                            className="p-4 bg-white border-2 border-gray-200 rounded-xl font-mono text-2xl font-bold hover:border-blue-500 transition"
                        >
                            #{id}
                        </button>
                    ))}
                    {activeRooms.length === 0 && <p className="text-gray-400 col-span-2">待機中のルームはありません</p>}
                </div>
            </div>
        </div>
    );
}