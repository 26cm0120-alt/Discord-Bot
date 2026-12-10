#!/bin/bash
set -u

engine_pid=
bot_pid=
probe_pid=
clock_source=seconds
shutting_down=0
pending_signal=0

log() {
    printf '%s\n' "$*" >&2
}

monotonic_ms() {
    local clock_value clock_seconds clock_fraction

    case "$clock_source" in
        uptime)
            if IFS=' ' read -r clock_value _ < /proc/uptime \
                && [[ "$clock_value" =~ ^([0-9]+)(\.([0-9]+))?$ ]]; then
                clock_seconds=${BASH_REMATCH[1]}
                clock_fraction=${BASH_REMATCH[3]:-0}
                clock_fraction="${clock_fraction}00"
                clock_fraction=${clock_fraction:0:2}
                monotonic_ms_value=$((10#$clock_seconds * 1000 + 10#$clock_fraction * 10))
                return 0
            fi
            ;;
        date_ms)
            clock_value=$(date +%s%3N 2>/dev/null || true)
            if [[ "$clock_value" =~ ^[0-9]+$ ]]; then
                monotonic_ms_value=$clock_value
                return 0
            fi
            ;;
        date_seconds)
            clock_value=$(date +%s 2>/dev/null || true)
            if [[ "$clock_value" =~ ^[0-9]+$ ]]; then
                monotonic_ms_value=$((clock_value * 1000))
                return 0
            fi
            ;;
        seconds)
            monotonic_ms_value=$((SECONDS * 1000))
            return 0
            ;;
    esac

    return 1
}

select_clock() {
    local clock_value

    if IFS=' ' read -r clock_value _ < /proc/uptime \
        && [[ "$clock_value" =~ ^([0-9]+)(\.([0-9]+))?$ ]]; then
        clock_source=uptime
        return
    fi

    clock_value=$(date +%s%3N 2>/dev/null || true)
    if [[ "$clock_value" =~ ^[0-9]+$ ]]; then
        clock_source=date_ms
        return
    fi

    clock_value=$(date +%s 2>/dev/null || true)
    if [[ "$clock_value" =~ ^[0-9]+$ ]]; then
        clock_source=date_seconds
        return
    fi

    clock_source=seconds
}

check_settings_symlinks() {
    local remainder component current_path

    if [[ -L /data ]]; then
        log "/dataがシンボリックリンクです。マウント先を確認してください。"
        return 1
    fi
    if [[ "$settings_path" != /data/* || "$settings_path" == */ ]]; then
        log "BOT_SETTINGS_PATHは/data配下に指定してください。"
        return 1
    fi

    remainder=${settings_path#/data/}
    if [[ -z "$remainder" ]]; then
        log "BOT_SETTINGS_PATHに設定ファイル名がありません。設定パスを確認してください。"
        return 1
    fi
    current_path=/data
    while [[ -n "$remainder" ]]; do
        component=${remainder%%/*}
        if [[ -z "$component" || "$component" == . || "$component" == .. ]]; then
            log "BOT_SETTINGS_PATHに空または相対ディレクトリ成分があります。設定パスを確認してください。"
            return 1
        fi
        current_path="$current_path/$component"
        if [[ -L "$current_path" ]]; then
            log "$current_pathがシンボリックリンクです。設定パスを確認してください。"
            return 1
        fi
        if [[ "$remainder" == */* ]]; then
            remainder=${remainder#*/}
        else
            remainder=
        fi
    done

    if [[ -L "$settings_path.bak" ]]; then
        log "$settings_path.bakがシンボリックリンクです。設定バックアップのパスを確認してください。"
        return 1
    fi
}

defer_signal_handlers() {
    pending_signal=0
    trap 'if ((pending_signal == 0)); then pending_signal=143; fi' TERM
    trap 'if ((pending_signal == 0)); then pending_signal=130; fi' INT
}

restore_signal_handlers() {
    trap 'handle_signal 143' TERM
    trap 'handle_signal 130' INT
    if ((pending_signal != 0)); then
        handle_signal "$pending_signal"
    fi
}

shutdown_children() {
    local deadline_ms
    local children_alive
    local kill_deadline_ms
    local now_ms

    trap '' TERM INT

    if [[ -n "$probe_pid" ]]; then
        kill -TERM "$probe_pid" 2>/dev/null || true
    fi
    if [[ -n "$bot_pid" ]]; then
        kill -TERM "$bot_pid" 2>/dev/null || true
    fi
    if [[ -n "$engine_pid" ]]; then
        kill -TERM "$engine_pid" 2>/dev/null || true
    fi

    # Docker既定の停止猶予10秒を超えないよう、SIGTERM後の全体待機を9秒にする。
    if monotonic_ms; then
        deadline_ms=$((monotonic_ms_value + 9000))
    else
        log "固定した時計を読み取れないため、子プロセスを強制終了します。"
        deadline_ms=0
    fi
    while :; do
        children_alive=0
        if [[ -n "$probe_pid" ]] && kill -0 "$probe_pid" 2>/dev/null; then
            children_alive=1
        fi
        if [[ -n "$bot_pid" ]] && kill -0 "$bot_pid" 2>/dev/null; then
            children_alive=1
        fi
        if [[ -n "$engine_pid" ]] && kill -0 "$engine_pid" 2>/dev/null; then
            children_alive=1
        fi
        ((children_alive)) || break
        if ! monotonic_ms; then
            log "固定した時計を読み取れないため、子プロセスを強制終了します。"
            break
        fi
        now_ms=$monotonic_ms_value
        if ((now_ms >= deadline_ms)); then
            break
        fi
        sleep 0.1
    done

    if [[ -n "$probe_pid" ]] && kill -0 "$probe_pid" 2>/dev/null; then
        kill -KILL "$probe_pid" 2>/dev/null || true
    fi
    if [[ -n "$bot_pid" ]] && kill -0 "$bot_pid" 2>/dev/null; then
        kill -KILL "$bot_pid" 2>/dev/null || true
    fi
    if [[ -n "$engine_pid" ]] && kill -0 "$engine_pid" 2>/dev/null; then
        kill -KILL "$engine_pid" 2>/dev/null || true
    fi

    # SIGKILL後の回収待ちは全体で約0.5秒に制限する。
    if monotonic_ms; then
        kill_deadline_ms=$((monotonic_ms_value + 500))
        while :; do
            children_alive=0
            if [[ -n "$probe_pid" ]] && kill -0 "$probe_pid" 2>/dev/null; then
                children_alive=1
            fi
            if [[ -n "$bot_pid" ]] && kill -0 "$bot_pid" 2>/dev/null; then
                children_alive=1
            fi
            if [[ -n "$engine_pid" ]] && kill -0 "$engine_pid" 2>/dev/null; then
                children_alive=1
            fi
            ((children_alive)) || break
            if ! monotonic_ms; then
                log "固定した時計を読み取れないため、子プロセスの回収待ちを打ち切ります。"
                break
            fi
            now_ms=$monotonic_ms_value
            if ((now_ms >= kill_deadline_ms)); then
                break
            fi
            sleep 0.05
        done
    else
        log "固定した時計を読み取れないため、子プロセスの回収待ちを打ち切ります。"
    fi

    if [[ -n "$bot_pid" ]]; then
        if ! kill -0 "$bot_pid" 2>/dev/null; then
            wait "$bot_pid" 2>/dev/null || true
        fi
        bot_pid=
    fi
    if [[ -n "$probe_pid" ]]; then
        if ! kill -0 "$probe_pid" 2>/dev/null; then
            wait "$probe_pid" 2>/dev/null || true
        fi
        probe_pid=
    fi
    if [[ -n "$engine_pid" ]]; then
        if ! kill -0 "$engine_pid" 2>/dev/null; then
            wait "$engine_pid" 2>/dev/null || true
        fi
        engine_pid=
    fi
    # 期限内に回収できずゾンビが残っても、コンテナ終了時に回収される。
}

handle_signal() {
    local exit_status=$1

    if ((shutting_down)); then
        return
    fi
    shutting_down=1
    log "終了シグナルを受信しました。BotとVOICEVOX Engineを停止します。"
    shutdown_children
    exit "$exit_status"
}

trap 'handle_signal 143' TERM
trap 'handle_signal 130' INT

select_clock

# BOT_SETTINGS_PATHが未設定または空文字なら既定値を使用する。
settings_path=${BOT_SETTINGS_PATH:-/data/.bot-settings.json}
export BOT_SETTINGS_PATH="$settings_path"
settings_dir=$(dirname -- "$settings_path")
if ! check_settings_symlinks; then
    exit 1
fi
if ! mkdir -p /data; then
    log "/dataを作成できません。マウント先の権限を確認してください。"
    exit 1
fi
if ! check_settings_symlinks; then
    exit 1
fi
# Bashでは前景のchown/gosuがマウントI/Oで停止すると、trapの実行も遅れる。
# 全ディレクトリ成分を再検査して差し替え窓を狭め、-hで末尾リンクの追跡を防ぐが、
# openat2等で検査とchownを原子的に行えず中間成分の完全なTOCTOU対策ではない。
if ! check_settings_symlinks; then
    exit 1
fi
if ! chown -h user:user /data; then
    log "/dataの所有者をuserに変更できません。マウント先の権限を確認してください。"
    exit 1
fi
if { [[ -e "$settings_path" ]] || [[ -L "$settings_path" ]]; } && [[ ! -f "$settings_path" ]]; then
    log "$settings_pathが通常ファイルではありません。設定パスを確認してください。"
    exit 1
fi
if { [[ -e "$settings_path.bak" ]] || [[ -L "$settings_path.bak" ]]; } && [[ ! -f "$settings_path.bak" ]]; then
    log "$settings_path.bakが通常ファイルではありません。設定バックアップのパスを確認してください。"
    exit 1
fi
if [[ -f "$settings_path" ]]; then
    if ! check_settings_symlinks; then
        exit 1
    fi
    if ! chown -h user:user "$settings_path"; then
        log "$settings_pathの所有者をuserに変更できません。ファイル権限を確認してください。"
        exit 1
    fi
fi
if [[ -f "$settings_path.bak" ]]; then
    if ! check_settings_symlinks; then
        exit 1
    fi
    if ! chown -h user:user "$settings_path.bak"; then
        log "$settings_path.bakの所有者をuserに変更できません。ファイル権限を確認してください。"
        exit 1
    fi
fi
if ! gosu user test -w /data \
    || ! gosu user test -x /data \
    || ! gosu user test -w "$settings_dir" \
    || ! gosu user test -x "$settings_dir" \
    || { [[ -f "$settings_path" ]] && {
        ! gosu user test -r "$settings_path" || ! gosu user test -w "$settings_path"
    }; }; then
    log "userが/dataまたは$settings_pathとそのディレクトリを読み書きできません。マウント先の権限を確認してください。"
    exit 1
fi
if [[ -f "$settings_path.bak" ]] \
    && { ! gosu user test -r "$settings_path.bak" || ! gosu user test -w "$settings_path.bak"; }; then
    log "userが$settings_path.bakを読み書きできません。バックアップファイルの権限を確認してください。"
    exit 1
fi

# 公式イメージのENTRYPOINTを使い、VV_HOSTでlocalhostだけにバインドする。
defer_signal_handlers
VV_HOST=127.0.0.1 /entrypoint.sh &
engine_pid=$!
restore_signal_handlers

log "VOICEVOX Engineの起動を待っています。"
if ! monotonic_ms; then
    log "起動時に選択した時計を読み取れません。"
    shutting_down=1
    shutdown_children
    exit 1
fi
deadline_ms=$((monotonic_ms_value + 300000))
next_startup_log=$((deadline_ms - 300000 + 15000))
while :; do
    if ! monotonic_ms; then
        log "起動時に選択した時計を読み取れません。"
        shutting_down=1
        shutdown_children
        exit 1
    fi
    now_ms=$monotonic_ms_value
    remaining_ms=$((deadline_ms - now_ms))
    if ((remaining_ms <= 0)); then
        log "VOICEVOX Engineが300秒以内に起動しませんでした。"
        shutting_down=1
        shutdown_children
        exit 1
    fi
    probe_timeout_ms=4000
    if ((remaining_ms < probe_timeout_ms)); then
        probe_timeout_ms=$remaining_ms
    fi
    defer_signal_handlers
    VOICEVOX_PROBE_TIMEOUT_MS=$probe_timeout_ms node -e "fetch('http://127.0.0.1:50021/version', {signal: AbortSignal.timeout(Number(process.env.VOICEVOX_PROBE_TIMEOUT_MS))}).then(response => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))" &
    probe_pid=$!
    restore_signal_handlers
    while :; do
        running_jobs=$(jobs -pr)
        running_jobs=${running_jobs//$'\n'/ }
        if [[ " $running_jobs " != *" $probe_pid "* ]]; then
            break
        fi
        if ! monotonic_ms; then
            log "起動時に選択した時計を読み取れません。"
            shutting_down=1
            shutdown_children
            exit 1
        fi
        now_ms=$monotonic_ms_value
        if ! kill -0 "$engine_pid" 2>/dev/null; then
            wait "$engine_pid" 2>/dev/null || true
            engine_pid=
            log "VOICEVOX Engineが起動前に終了しました。"
            shutting_down=1
            shutdown_children
            exit 1
        fi
        if ((now_ms >= deadline_ms)); then
            log "VOICEVOX Engineが300秒以内に起動しませんでした。"
            shutting_down=1
            shutdown_children
            exit 1
        fi
        if ((now_ms >= next_startup_log)); then
            log "VOICEVOX Engineの起動を引き続き待っています。"
            next_startup_log=$((now_ms + 15000))
        fi
        sleep 0.05
    done
    if wait "$probe_pid"; then
        probe_succeeded=1
    else
        probe_succeeded=0
    fi
    probe_pid=
    if ! monotonic_ms; then
        log "起動時に選択した時計を読み取れません。"
        shutting_down=1
        shutdown_children
        exit 1
    fi
    now_ms=$monotonic_ms_value
    if ! kill -0 "$engine_pid" 2>/dev/null; then
        wait "$engine_pid" 2>/dev/null || true
        engine_pid=
        log "VOICEVOX Engineが起動前に終了しました。"
        shutting_down=1
        shutdown_children
        exit 1
    fi
    if ((now_ms >= deadline_ms)); then
        log "VOICEVOX Engineが300秒以内に起動しませんでした。"
        shutting_down=1
        shutdown_children
        exit 1
    fi
    if ((probe_succeeded)); then
        break
    fi
    if ((now_ms >= next_startup_log)); then
        log "VOICEVOX Engineの起動を引き続き待っています。"
        next_startup_log=$((now_ms + 15000))
    fi
    sleep 0.2
done

log "VOICEVOX Engineの起動を確認しました。Botを起動します。"
defer_signal_handlers
gosu user node src/main.js &
bot_pid=$!
restore_signal_handlers

while :; do
    if ! kill -0 "$engine_pid" 2>/dev/null; then
        wait "$engine_pid" 2>/dev/null
        process_status=$?
        engine_pid=
        log "VOICEVOX Engineが終了しました（終了コード: $process_status）。"
        break
    fi
    if ! kill -0 "$bot_pid" 2>/dev/null; then
        wait "$bot_pid" 2>/dev/null
        process_status=$?
        bot_pid=
        log "Botが終了しました（終了コード: $process_status）。"
        break
    fi
    sleep 0.2
done

shutting_down=1
shutdown_children
exit 1
