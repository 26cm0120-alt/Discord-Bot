import assert from "node:assert/strict";
import test from "node:test";
import { migrateCommunityTopics, upsertTopicSchedule } from "../src/community-topics.js";
import { createWeeklyTopicScheduler } from "../src/weekly-topic-scheduler.js";

const topics = ["話題A", "話題B", "話題C"];
const sunday = { year: 2026, month: 12, day: 20, weekday: 0, hour: 21 };
const nextSunday = { ...sunday, day: 27 };

test("固定話題は毎週同じで、話題番号を進めず投稿日を保存する", async () => {
  const schedule = { channelId: "fixed", day: 0, hour: 21, topicIndex: 1, fixedTopicIndex: 2 };
  const settings = { customTopics: topics, topicSchedules: [schedule] };
  const posts = [];
  const saved = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]),
    save: () => saved.push({ ...schedule }),
  });
  await scheduler.run(settings, sunday, []);
  await scheduler.run(settings, sunday, []);
  await scheduler.run(settings, nextSunday, []);
  assert.deepEqual(posts, [["fixed", "話題C"], ["fixed", "話題C"]]);
  assert.deepEqual(saved.map((entry) => entry.lastPostedDate), ["2026-12-20", "2026-12-27"]);
  assert.equal(schedule.topicIndex, 1);
});

test("固定指定のない予定は従来どおり話題を進める", async () => {
  const schedule = { channelId: "rotating", day: 0, hour: 21, topicIndex: 1 };
  const settings = { customTopics: topics, topicSchedules: [schedule] };
  const posts = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (_, topic) => posts.push(topic), save: () => {},
  });
  await scheduler.run(settings, sunday, []);
  await scheduler.run(settings, nextSunday, []);
  assert.deepEqual(posts, ["話題B", "話題C"]);
  assert.equal(schedule.topicIndex, 0);
});

test("固定と順送りが混在しても互いの番号に影響しない", async () => {
  const fixed = { channelId: "fixed", day: 0, hour: 21, topicIndex: 2, fixedTopicIndex: 0 };
  const rotating = { channelId: "rotating", day: 0, hour: 21, topicIndex: 1 };
  const settings = { customTopics: topics, topicSchedules: [fixed, rotating] };
  const posts = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => {},
  });
  await scheduler.run(settings, sunday, []);
  await scheduler.run(settings, nextSunday, []);
  assert.deepEqual(posts, [["fixed", "話題A"], ["rotating", "話題B"], ["fixed", "話題A"], ["rotating", "話題C"]]);
  assert.equal(fixed.topicIndex, 2);
  assert.equal(rotating.topicIndex, 0);
});

test("移行と既存予定の更新で固定番号を保持する", () => {
  const { community } = migrateCommunityTopics({
    customTopics: topics,
    topicSchedules: [{ channelId: "fixed", day: 0, hour: 21, topicIndex: 1, fixedTopicIndex: 2 }],
  });
  upsertTopicSchedule(community, { channelId: "fixed", day: 6, hour: 20 }, topics.length);
  assert.equal(community.topicSchedules[0].fixedTopicIndex, 2);
  assert.equal(community.topicSchedules[0].topicIndex, 1);
});

test("固定番号が話題数以上なら剰余を使い、不正な指定は順送りに戻す", async () => {
  const schedules = [
    { channelId: "large", day: 0, hour: 21, topicIndex: 0, fixedTopicIndex: 5 },
    ...[null, undefined, -1, 1.5, "1"].map((fixedTopicIndex, index) => ({
      channelId: String(index), day: 0, hour: 21, topicIndex: 1, fixedTopicIndex,
    })),
  ];
  const posts = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => {},
  });
  await scheduler.run({ customTopics: topics, topicSchedules: schedules }, sunday, []);
  assert.deepEqual(posts, [["large", "話題C"], ...[0, 1, 2, 3, 4].map((index) => [String(index), "話題B"])]);
  assert.equal(schedules[0].topicIndex, 0);
  assert.ok(schedules.slice(1).every((schedule) => schedule.topicIndex === 2));
});
