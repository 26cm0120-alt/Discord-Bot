const DAY_MS = 24 * 60 * 60 * 1000;

function dateString(parts) {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

// 日本時間の日付を日曜始まりの週にまとめる。UTCは日付の計算だけに使う。
function weekStart(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(timestamp)) return null;
  const parsed = new Date(timestamp);
  if (parsed.toISOString().slice(0, 10) !== date) return null;
  return timestamp - parsed.getUTCDay() * DAY_MS;
}

export function isWeeklyTopicDue(schedule, schedules, now) {
  if (!schedule || typeof schedule.channelId !== "string" || !schedule.channelId
    || !Number.isInteger(schedule.day) || schedule.day < 0 || schedule.day > 6
    || !Number.isInteger(schedule.hour) || schedule.hour < 0 || schedule.hour > 23
    || now.weekday !== schedule.day || now.hour < schedule.hour) return false;

  const currentWeek = weekStart(dateString(now));
  if (currentWeek === null) return false;
  return !schedules.some((item) => item?.channelId === schedule.channelId
    && weekStart(item.lastPostedDate) === currentWeek);
}

export function createWeeklyTopicScheduler({ post, save, onPosted, onError, nowMs = Date.now }) {
  const retryAt = new Map();
  let running = false;

  return {
    resetRetry(channelId) {
      retryAt.delete(channelId);
    },
    async run(settings, now, fallbackTopics) {
      if (running || !Array.isArray(settings.topicSchedules)) return;
      running = true;
      try {
        const today = dateString(now);
        const topics = settings.customTopics.length ? settings.customTopics : fallbackTopics;
        if (!topics.length) return;
        for (const schedule of settings.topicSchedules) {
          if (!isWeeklyTopicDue(schedule, settings.topicSchedules, now)) continue;
          const previousAttempt = retryAt.get(schedule.channelId);
          if (previousAttempt !== undefined && nowMs() - previousAttempt < 60_000) continue;
          retryAt.set(schedule.channelId, nowMs());
          const index = Number.isInteger(schedule.topicIndex) && schedule.topicIndex >= 0 ? schedule.topicIndex : 0;
          const fixed = Number.isInteger(schedule.fixedTopicIndex) && schedule.fixedTopicIndex >= 0;
          const selectedIndex = fixed ? schedule.fixedTopicIndex : index;
          try {
            await post(schedule.channelId, topics[selectedIndex % topics.length]);
            schedule.lastPostedDate = today;
            if (!fixed) schedule.topicIndex = (index + 1) % topics.length;
            save();
            retryAt.delete(schedule.channelId);
            onPosted?.(schedule.channelId, today);
          } catch (error) {
            onError?.(error, schedule.channelId);
          }
        }
      } finally {
        running = false;
      }
    },
  };
}
