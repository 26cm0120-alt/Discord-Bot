import assert from "node:assert/strict";
import test from "node:test";
import { createWeeklyTopicScheduler, isWeeklyTopicDue } from "../src/weekly-topic-scheduler.js";

function schedule(channelId, day, topicIndex = 0, lastPostedDate = null) {
  return { channelId, day, hour: 21, topicIndex, lastPostedDate };
}

const saturday = { year: 2026, month: 12, day: 26, weekday: 6, hour: 21 };
const sunday = { year: 2026, month: 12, day: 27, weekday: 0, hour: 21 };

test("指定曜日と日本時間の時刻に達した予定だけが対象になる", () => {
  const entry = schedule("anime", 6);
  assert.equal(isWeeklyTopicDue(entry, [entry], { ...saturday, hour: 20 }), false);
  assert.equal(isWeeklyTopicDue(entry, [entry], saturday), true);
  assert.equal(isWeeklyTopicDue(entry, [entry], { ...saturday, hour: 23 }), true);
  assert.equal(isWeeklyTopicDue(entry, [entry], sunday), false);
  assert.equal(isWeeklyTopicDue({ ...entry, channelId: null }, [entry], saturday), false);
});

test("同じチャンネルには日曜始まりの同じ週に二度投稿しない", () => {
  const entry = schedule("game", 6);
  const posted = schedule("game", 0, 1, "2026-12-20");
  assert.equal(isWeeklyTopicDue(entry, [entry, posted], saturday), false);
  assert.equal(isWeeklyTopicDue({ ...entry, day: 0 }, [posted], sunday), true);
  assert.equal(isWeeklyTopicDue({ ...entry, lastPostedDate: "2026-02-30" }, [entry], saturday), true);
});

test("複数チャンネルは話題番号を別々に進め、再実行しても重複しない", async () => {
  const settings = { customTopics: ["A", "B", "C"], topicSchedules: [
    schedule("anime", 6, 0), schedule("game", 6, 2), schedule("anime", 6, 1), schedule("sunday", 0, 1),
  ] };
  const posts = [];
  let saves = 0;
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => { saves += 1; },
  });
  await scheduler.run(settings, saturday, []);
  await scheduler.run(settings, saturday, []);
  await scheduler.run(settings, sunday, []);
  assert.deepEqual(posts, [["anime", "A"], ["game", "C"], ["sunday", "B"]]);
  assert.equal(saves, 3);
  assert.equal(settings.topicSchedules[0].topicIndex, 1);
  assert.equal(settings.topicSchedules[1].topicIndex, 0);
  assert.equal(settings.topicSchedules[3].lastPostedDate, "2026-12-27");
});

test("投稿失敗は他の予定を妨げず、失敗したチャンネルだけ再試行を待つ", async () => {
  let clock = 100_000;
  const settings = { customTopics: [], topicSchedules: [schedule("failed", 6), schedule("ok", 6)] };
  const posts = [];
  const errors = [];
  const scheduler = createWeeklyTopicScheduler({
    nowMs: () => clock,
    post: async (channel, topic) => {
      posts.push([channel, topic]);
      if (channel === "failed" && clock === 100_000) throw new Error("失敗");
    },
    save: () => {}, onError: (_error, channel) => errors.push(channel),
  });
  await scheduler.run(settings, saturday, ["内蔵"]);
  clock += 59_000;
  await scheduler.run(settings, saturday, ["内蔵"]);
  clock += 1_000;
  await scheduler.run(settings, saturday, ["内蔵"]);
  assert.deepEqual(posts, [["failed", "内蔵"], ["ok", "内蔵"], ["failed", "内蔵"]]);
  assert.deepEqual(errors, ["failed"]);
});

test("投稿処理が重なっても同じ予定を二重送信しない", async () => {
  let finishPost;
  const pending = new Promise((resolve) => { finishPost = resolve; });
  let calls = 0;
  const settings = { customTopics: ["A"], topicSchedules: [schedule("channel", 6)] };
  const scheduler = createWeeklyTopicScheduler({ post: async () => { calls += 1; await pending; }, save: () => {} });
  const first = scheduler.run(settings, saturday, []);
  await scheduler.run(settings, saturday, []);
  finishPost();
  await first;
  assert.equal(calls, 1);
});
