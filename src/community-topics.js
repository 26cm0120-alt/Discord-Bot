const legacyFields = {
  topicChannelId: "channelId",
  topicDay: "day",
  topicHour: "hour",
  topicLastPostedDate: "lastPostedDate",
  topicIndex: "topicIndex",
};

function emptySchedule() {
  return { channelId: null, day: 0, hour: 20, lastPostedDate: null, topicIndex: 0 };
}

// 旧形式の値をそのまま引き継ぎ、他のコミュニティ設定も保持する。
export function migrateCommunityTopics(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const community = { ...source };
  const hasLegacy = Object.keys(legacyFields).some((key) => Object.hasOwn(source, key));
  const legacySchedule = emptySchedule();
  for (const [oldKey, newKey] of Object.entries(legacyFields)) {
    if (Object.hasOwn(source, oldKey)) legacySchedule[newKey] = source[oldKey];
    delete community[oldKey];
  }

  if (Object.hasOwn(source, "topicSchedules") && !Array.isArray(source.topicSchedules)) {
    throw new Error("週次話題のスケジュール形式が不正です。設定を保持して移行を停止します。");
  }
  if (Array.isArray(source.topicSchedules)) {
    community.topicSchedules = [...source.topicSchedules];
    if (hasLegacy) {
      const matching = community.topicSchedules.some((schedule) => schedule
        && Object.values(legacyFields).every((key) => schedule[key] === legacySchedule[key]));
      if (!matching) throw new Error("週次話題の新旧設定が一致しません。設定を保持して移行を停止します。");
    }
  } else {
    community.topicSchedules = hasLegacy ? [legacySchedule] : [];
  }
  return { community, migrated: hasLegacy };
}

// 同じチャンネルの予定を更新するときは、最終投稿日と話題番号を保持する。
export function upsertTopicSchedule(community, { channelId, day, hour }, topicCount) {
  const existing = community.topicSchedules.find((schedule) => schedule?.channelId === channelId);
  if (existing) {
    const changed = existing.day !== day || existing.hour !== hour;
    existing.day = day;
    existing.hour = hour;
    return { schedule: existing, created: false, changed };
  }
  const count = Number.isInteger(topicCount) && topicCount > 0 ? topicCount : 1;
  const active = community.topicSchedules.filter((schedule) => schedule?.channelId);
  const used = new Set(active.map((schedule) => schedule.topicIndex)
    .filter((index) => Number.isInteger(index) && index >= 0).map((index) => index % count));
  let topicIndex = 0;
  while (topicIndex < count && used.has(topicIndex)) topicIndex += 1;
  if (topicIndex === count) topicIndex = active.length % count;
  const schedule = {
    channelId, day, hour, topicIndex,
    lastPostedDate: community.topicPostHistory?.[channelId] ?? null,
  };
  community.topicSchedules.push(schedule);
  if (community.topicPostHistory) delete community.topicPostHistory[channelId];
  return { schedule, created: true, changed: true };
}

// 削除後に同じ週に再登録しても重複投稿しないよう、最終投稿日を引き継ぐ。
export function removeTopicSchedule(community, channelId) {
  const index = community.topicSchedules.findIndex((schedule) => schedule?.channelId === channelId);
  if (index < 0) return false;
  const [removed] = community.topicSchedules.splice(index, 1);
  if (removed.lastPostedDate) {
    community.topicPostHistory = { ...community.topicPostHistory, [channelId]: removed.lastPostedDate };
  }
  return true;
}
