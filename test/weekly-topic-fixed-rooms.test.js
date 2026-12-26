import assert from "node:assert/strict";
import test from "node:test";
import { createWeeklyTopicScheduler } from "../src/weekly-topic-scheduler.js";

test("4部屋は指定の曜日・時刻に固定話題を投稿し、番号を進めない", async () => {
  const topics = [
    "最近あったチョアヨ(良い)な出来事を教えて",
    "今日食べたものはなんですか?",
    "最近見たアニメを教えて",
    "コンパスのリプレイで面白いプレイ・デッキがあれば見せて",
  ];
  const rooms = [
    { channelId: "1387350968462737481", day: 5, fixedTopicIndex: 0, topicIndex: 0, date: 25 },
    { channelId: "1424790648778784768", day: 3, fixedTopicIndex: 1, topicIndex: 1, date: 23 },
    { channelId: "1424790782157787227", day: 6, fixedTopicIndex: 2, topicIndex: 2, date: 26 },
    { channelId: "1389174570790944850", day: 0, fixedTopicIndex: 3, topicIndex: 2, date: 27, lastPostedDate: "2026-12-20" },
  ];
  const schedules = rooms.map(({ date, ...room }) => ({ hour: 21, lastPostedDate: null, ...room }));
  const settings = { customTopics: topics, topicSchedules: schedules };
  const posts = [];
  let saves = 0;
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => { saves += 1; },
  });
  for (const room of [...rooms].sort((a, b) => a.date - b.date)) {
    const now = { year: 2026, month: 12, day: room.date, weekday: room.day, hour: 20 };
    const before = posts.length;
    await scheduler.run(settings, now, []);
    assert.equal(posts.length, before);
    await scheduler.run(settings, { ...now, hour: 21 }, []);
    await scheduler.run(settings, { ...now, hour: 21 }, []);
    assert.equal(posts.length, before + 1);
    assert.deepEqual(posts.at(-1), [room.channelId, topics[room.fixedTopicIndex]]);
    const schedule = schedules.find((entry) => entry.channelId === room.channelId);
    assert.equal(schedule.topicIndex, room.topicIndex);
    assert.equal(schedule.lastPostedDate, `2026-12-${room.date}`);
  }
  assert.equal(saves, 4);
});
