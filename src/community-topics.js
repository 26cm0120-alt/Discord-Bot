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

// 投稿処理とコマンドの移行が済むまで、旧フィールドを先頭の予定に対応させる。
export function attachLegacyTopicAccessors(community) {
  for (const [oldKey, newKey] of Object.entries(legacyFields)) {
    Object.defineProperty(community, oldKey, {
      configurable: true,
      get: () => (community.topicSchedules[0] ?? emptySchedule())[newKey],
      set: (value) => {
        if (!community.topicSchedules[0]) community.topicSchedules.push(emptySchedule());
        community.topicSchedules[0][newKey] = value;
      },
    });
  }
  return community;
}
