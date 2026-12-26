import assert from "node:assert/strict";
import test from "node:test";
import { migrateCommunityTopics, upsertTopicSchedule } from "../src/community-topics.js";
import { createWeeklyTopicScheduler } from "../src/weekly-topic-scheduler.js";

test("既存のコンパス予定は日曜21時に引き継いだ3件目を投稿する", async () => {
  const topics = [
    "最近あったチョアヨ(良い)な出来事を教えて",
    "今日食べたものはなんですか？",
    "最近見たアニメを教えて",
    "コンパスのリプレイで面白いプレイ・デッキがあれば見せて",
  ];
  const { community } = migrateCommunityTopics({
    topicChannelId: "compass", topicDay: 0, topicHour: 21,
    topicLastPostedDate: "2026-12-20", topicIndex: 2, customTopics: topics,
  });
  const posts = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => {},
  });
  const sunday = { year: 2026, month: 12, day: 27, weekday: 0, hour: 21 };
  await scheduler.run(community, { ...sunday, hour: 20 }, []);
  assert.deepEqual(posts, []);
  await scheduler.run(community, sunday, []);
  await scheduler.run(community, sunday, []);
  assert.deepEqual(posts, [["compass", topics[2]]]);
  assert.equal(community.topicSchedules[0].lastPostedDate, "2026-12-27");
  assert.equal(community.topicSchedules[0].topicIndex, 3);
  assert.deepEqual(community.customTopics, topics);
});

test("土曜と日曜の予定を独立して投稿し、共有話題の変更を反映する", async () => {
  const { community } = migrateCommunityTopics(undefined);
  community.customTopics = ["話題A", "話題B", "話題C"];
  upsertTopicSchedule(community, { channelId: "anime", day: 6, hour: 21 }, 3);
  upsertTopicSchedule(community, { channelId: "compass", day: 0, hour: 21 }, 3);
  const posts = [];
  const scheduler = createWeeklyTopicScheduler({
    post: async (channel, topic) => posts.push([channel, topic]), save: () => {},
  });
  const saturday = { year: 2026, month: 12, day: 26, weekday: 6, hour: 21 };
  const sunday = { year: 2026, month: 12, day: 27, weekday: 0, hour: 21 };
  await scheduler.run(community, saturday, []);
  community.customTopics[1] = "更新した話題B";
  await scheduler.run(community, sunday, []);
  await scheduler.run(community, sunday, []);
  assert.deepEqual(posts, [["anime", "話題A"], ["compass", "更新した話題B"]]);
  assert.deepEqual(community.topicSchedules.map((entry) => entry.lastPostedDate), ["2026-12-26", "2026-12-27"]);
  assert.deepEqual(community.topicSchedules.map((entry) => entry.topicIndex), [1, 2]);
});
