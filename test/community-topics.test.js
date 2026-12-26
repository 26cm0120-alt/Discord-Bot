import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateCommunityTopics, removeTopicSchedule, upsertTopicSchedule } from "../src/community-topics.js";
import { isWeeklyTopicDue } from "../src/weekly-topic-scheduler.js";
import { loadSettings, saveSettings } from "../src/settings-store.js";

test("旧形式の予定と共有話題を引き継ぐ", () => {
  const previous = {
    managerRoleId: "role",
    topicChannelId: "channel",
    topicDay: 0,
    topicHour: 21,
    topicLastPostedDate: "2026-12-13",
    topicIndex: 1,
    customTopics: ["話題A", "話題B"],
    tournaments: { event: { name: "大会" } },
  };
  const original = structuredClone(previous);
  const { community, migrated } = migrateCommunityTopics(previous);

  assert.equal(migrated, true);
  assert.deepEqual(previous, original);
  assert.deepEqual(community, {
    managerRoleId: "role",
    customTopics: ["話題A", "話題B"],
    tournaments: { event: { name: "大会" } },
    topicSchedules: [{ channelId: "channel", day: 0, hour: 21, lastPostedDate: "2026-12-13", topicIndex: 1 }],
  });
  assert.deepEqual(migrateCommunityTopics(community), { community, migrated: false });
});

test("停止中の旧設定も話題番号を含めて保持する", () => {
  const { community } = migrateCommunityTopics({
    topicChannelId: null, topicDay: 6, topicHour: 21, topicLastPostedDate: null,
    topicIndex: 3, customTopics: ["話題"],
  });
  assert.deepEqual(community.topicSchedules, [
    { channelId: null, day: 6, hour: 21, lastPostedDate: null, topicIndex: 3 },
  ]);
  assert.deepEqual(community.customTopics, ["話題"]);
});

test("予定を追加・更新しても他の予定と投稿履歴を保持する", () => {
  const { community } = migrateCommunityTopics({ topicChannelId: "first", topicDay: 0, topicHour: 21, topicLastPostedDate: "2026-12-20", topicIndex: 2 });
  const second = upsertTopicSchedule(community, { channelId: "second", day: 6, hour: 21 }, 4);
  assert.equal(second.created, true);
  assert.equal(second.schedule.topicIndex, 0);
  const update = upsertTopicSchedule(community, { channelId: "first", day: 1, hour: 20 }, 4);
  assert.equal(update.created, false);
  assert.equal(update.changed, true);
  assert.deepEqual(community.topicSchedules[0], { channelId: "first", day: 1, hour: 20, lastPostedDate: "2026-12-20", topicIndex: 2 });
  assert.equal(community.topicSchedules[1].channelId, "second");
  assert.equal(upsertTopicSchedule(community, { channelId: "first", day: 1, hour: 20 }, 4).changed, false);
});

test("予定を削除して再登録しても同じ週の投稿を繰り返さない", () => {
  const { community } = migrateCommunityTopics({ topicChannelId: "first", topicDay: 0, topicHour: 21, topicLastPostedDate: "2026-12-20", topicIndex: 2 });
  upsertTopicSchedule(community, { channelId: "second", day: 6, hour: 21 }, 4);
  assert.equal(removeTopicSchedule(community, "first"), true);
  assert.equal(removeTopicSchedule(community, "first"), false);
  assert.equal(community.topicSchedules.length, 1);
  const { schedule } = upsertTopicSchedule(community, { channelId: "first", day: 0, hour: 21 }, 4);
  assert.equal(schedule.lastPostedDate, "2026-12-20");
  assert.equal(isWeeklyTopicDue(schedule, community.topicSchedules, { year: 2026, month: 12, day: 20, weekday: 0, hour: 22 }), false);
  assert.equal(isWeeklyTopicDue(schedule, community.topicSchedules, { year: 2026, month: 12, day: 27, weekday: 0, hour: 21 }), true);
});

test("既存の複数予定を再移行で変更しない", () => {
  const current = { customTopics: ["話題"], topicSchedules: [
    { channelId: "a", day: 6, hour: 21, lastPostedDate: null, topicIndex: 0 },
    { channelId: "b", day: 0, hour: 21, lastPostedDate: "2026-12-20", topicIndex: 1 },
  ] };
  assert.deepEqual(migrateCommunityTopics(current), { community: current, migrated: false });
});

test("新旧設定が矛盾する場合は移行を停止する", () => {
  assert.throws(() => migrateCommunityTopics({ topicChannelId: "old", topicSchedules: [] }), /新旧設定が一致しません/);
  assert.throws(() => migrateCommunityTopics({ topicSchedules: {} }), /形式が不正/);
});

test("設定がない場合は空の予定から始められる", () => {
  const { community, migrated } = migrateCommunityTopics(undefined);
  assert.equal(migrated, false);
  assert.deepEqual(community.topicSchedules, []);
  upsertTopicSchedule(community, { channelId: "new", day: 0, hour: 20 }, 3);
  assert.equal(community.topicSchedules[0].channelId, "new");
});

test("移行した設定を保存して再読込しても他の設定と話題を保持する", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "community-topics-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, ".bot-settings.json");
  const previous = {
    dictionary: [{ word: "語", reading: "ご" }],
    community: {
      topicChannelId: "channel", topicDay: 0, topicHour: 21,
      topicLastPostedDate: "2026-12-13", topicIndex: 1, customTopics: ["話題A", "話題B"],
    },
  };
  saveSettings(path, previous);
  const { community } = migrateCommunityTopics(loadSettings(path).community);
  saveSettings(path, { ...previous, community });
  const reloaded = loadSettings(path);
  assert.deepEqual(reloaded.dictionary, previous.dictionary);
  assert.deepEqual(reloaded.community.customTopics, previous.community.customTopics);
  assert.deepEqual(reloaded.community.topicSchedules, [
    { channelId: "channel", day: 0, hour: 21, lastPostedDate: "2026-12-13", topicIndex: 1 },
  ]);
  assert.equal(migrateCommunityTopics(reloaded.community).migrated, false);
});
