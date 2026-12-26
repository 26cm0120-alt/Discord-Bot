import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachLegacyTopicAccessors, migrateCommunityTopics } from "../src/community-topics.js";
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

test("移行後も既存の投稿処理とコマンドの更新を予定に反映する", () => {
  const { community } = migrateCommunityTopics({
    topicChannelId: "first", topicDay: 0, topicHour: 21, topicLastPostedDate: null, topicIndex: 1,
  });
  attachLegacyTopicAccessors(community);
  assert.equal(community.topicChannelId, "first");
  community.topicLastPostedDate = "2026-12-20";
  community.topicIndex = 2;
  community.topicChannelId = "updated";
  const saved = JSON.parse(JSON.stringify(community));
  assert.deepEqual(saved.topicSchedules, [
    { channelId: "updated", day: 0, hour: 21, lastPostedDate: "2026-12-20", topicIndex: 2 },
  ]);
  assert.equal(Object.hasOwn(saved, "topicChannelId"), false);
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
  attachLegacyTopicAccessors(community);
  assert.equal(migrated, false);
  assert.deepEqual(community.topicSchedules, []);
  community.topicChannelId = "new";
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
