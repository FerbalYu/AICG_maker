/**
 * Ant Design style notification store.
 *
 * Why this exists: failures used to be rendered as inline banners wedged between
 * the toolbar and the gallery (and as one-liners at the bottom of the composer),
 * so a failed load, save or generation could sit outside the viewport or be
 * scrolled past without the user ever noticing. Notifications float above the
 * layout in a fixed corner, so they are visible no matter which pane is open or
 * how far the gallery is scrolled.
 *
 * Modeled on https://antdv.com/components/notification (the Vue port of
 * https://ant.design/components/notification):
 *   notification.open / success / info / warning / error / destroy
 *   { message, description, placement, duration, key, onClick, btn }
 * `duration` is milliseconds; 0 means "stay until dismissed" (errors default to
 * 0 so a real failure cannot silently vanish), and hovering pauses the timer.
 *
 * This module is deliberately component-free: the queue and the timers live here,
 * the rendering lives in `NotificationHost`, so call sites can raise a
 * notification from anywhere without threading state through props.
 */
import type { ReactNode } from 'react';

export type NotificationPlacement = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
export type NotificationType = 'success' | 'info' | 'warning' | 'error';

export interface NotificationButton {
  label: string;
  onClick: () => void;
}

export interface NotificationArgs {
  message: ReactNode;
  description?: ReactNode;
  type?: NotificationType;
  /** Milliseconds before auto-close; 0 keeps it until the user closes it. */
  duration?: number;
  /** Same key replaces the notification already shown in that placement. */
  key?: string;
  placement?: NotificationPlacement;
  onClick?: () => void;
  btn?: NotificationButton;
  className?: string;
}

export interface Notice extends NotificationArgs {
  id: string;
  type: NotificationType;
  duration: number;
  placement: NotificationPlacement;
  pauseOnHover: boolean;
}

export interface NotificationHandle {
  close: () => void;
}

export interface NotificationConfig {
  placement?: NotificationPlacement;
  /** Default auto-close in ms; 0 disables auto-close globally. */
  duration?: number;
  pauseOnHover?: boolean;
  maxCount?: number;
}

/** Errors stay until dismissed unless the caller picks a duration. */
const ERROR_DURATION = 0;
const DEFAULT_DURATION = 4500;
/** Above every panel/toolbar layer in App.css (max 100) and the chat monitor (60). */
export const NOTIFICATION_Z_INDEX = 2000;

const DEFAULT_CONFIG: Required<NotificationConfig> = {
  placement: 'topRight',
  duration: DEFAULT_DURATION,
  pauseOnHover: true,
  maxCount: 3,
};

let notificationConfig: Required<NotificationConfig> = { ...DEFAULT_CONFIG };
let notices: Notice[] = [];
let sequence = 0;
const listeners = new Set<() => void>();
const timers = new Map<string, number>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return notices;
}

/** Keep at most `maxCount` notifications per placement, oldest first out. */
function trim(placement: NotificationPlacement) {
  const max = Math.max(1, notificationConfig.maxCount);
  const inPlacement = notices.filter((notice) => notice.placement === placement);
  if (inPlacement.length <= max) return;
  const dropped = new Set(inPlacement.slice(0, inPlacement.length - max).map((notice) => notice.id));
  for (const id of dropped) clearTimer(id);
  notices = notices.filter((notice) => !dropped.has(notice.id));
}

function clearTimer(id: string) {
  const handle = timers.get(id);
  if (handle !== undefined) {
    window.clearTimeout(handle);
    timers.delete(id);
  }
}

function scheduleTimer(notice: Notice) {
  clearTimer(notice.id);
  if (!notice.duration || notice.duration <= 0) return;
  const timer = window.setTimeout(() => close(notice.id), notice.duration);
  timers.set(notice.id, timer);
}

/**
 * Merge an incoming notification into the stack. A repeated `key` updates the
 * existing entry in place (Ant Design semantics) instead of stacking duplicates,
 * which matters for polling paths that can fail on every tick.
 */
function upsert(args: NotificationArgs, forcedType?: NotificationType): string {
  const type = forcedType ?? args.type ?? 'info';
  const placement = args.placement ?? notificationConfig.placement;
  const explicitDuration = args.duration;
  const duration =
    explicitDuration ?? (type === 'error' ? ERROR_DURATION : notificationConfig.duration);

  if (args.key) {
    const index = notices.findIndex(
      (notice) => notice.key === args.key && notice.placement === placement,
    );
    if (index >= 0) {
      const previous = notices[index];
      // Reuse the id: React then patches the mounted card instead of remounting it,
      // so a repeating failure refreshes its timer without replaying the entry
      // animation on every poll.
      const next: Notice = { ...previous, ...args, id: previous.id, type, duration, placement };
      notices = notices.map((notice, position) => (position === index ? next : notice));
      scheduleTimer(next);
      emit();
      return next.id;
    }
  }

  const notice: Notice = {
    ...args,
    id: `gm-notice-${(sequence += 1)}`,
    type,
    duration,
    placement,
    pauseOnHover: notificationConfig.pauseOnHover,
  };
  notices = [...notices, notice];
  trim(placement);
  scheduleTimer(notice);
  emit();
  return notice.id;
}

/**
 * Resolve a notice by internal id **or** by caller-supplied `key`. `destroy` is part
 * of the public surface (call sites clear a sticky failure by key once the retry
 * succeeds), and `key` is what those call sites actually know, so both have to work.
 */
function find(idOrKey: string) {
  return notices.find((notice) => notice.id === idOrKey || notice.key === idOrKey);
}

function close(idOrKey: string) {
  const target = find(idOrKey);
  if (!target) return;
  clearTimer(target.id);
  notices = notices.filter((notice) => notice.id !== target.id);
  emit();
}

function pause(id: string) {
  clearTimer(id);
}

function resume(id: string) {
  const target = notices.find((notice) => notice.id === id);
  if (target) scheduleTimer(target);
}

function wrap(id: string): NotificationHandle {
  return { close: () => close(id) };
}

export const notification = {
  config(options: NotificationConfig) {
    notificationConfig = { ...notificationConfig, ...options };
  },
  open(args: NotificationArgs) {
    return wrap(upsert(args));
  },
  success(args: NotificationArgs) {
    return wrap(upsert(args, 'success'));
  },
  info(args: NotificationArgs) {
    return wrap(upsert(args, 'info'));
  },
  warning(args: NotificationArgs) {
    return wrap(upsert(args, 'warning'));
  },
  error(args: NotificationArgs) {
    return wrap(upsert(args, 'error'));
  },
  /** Close one notification by id or by `key`, or everything when called without an argument. */
  destroy(idOrKey?: string) {
    if (idOrKey) {
      close(idOrKey);
      return;
    }
    for (const id of [...timers.keys()]) clearTimer(id);
    notices = [];
    emit();
  },
};

/** Convenience alias so call sites read as `notify.error({ ... })`. */
export const notify = notification;

export interface FailureReportOptions {
  /** Stable key so repeated failures replace instead of stacking. */
  key: string;
  /** Operation name used in the title, e.g. `加载历史记录`. */
  action: string;
  type?: NotificationType;
  placement?: NotificationPlacement;
  description?: ReactNode;
  btn?: NotificationButton;
}

/**
 * Single entry point for "<action>失败" reporting: turns a thrown value into a
 * notification whose title names the operation, so a bare `Failed to fetch`
 * never appears without context.
 */
export function reportFailure(cause: unknown, options: FailureReportOptions) {
  const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  return notification[options.type ?? 'error']({
    key: options.key,
    message: `${options.action}失败`,
    description: options.description ?? (detail || '请检查本地服务后重试。'),
    placement: options.placement,
    btn: options.btn,
  });
}

/** Store plumbing consumed by `NotificationHost`. */
export const notificationStore = {
  subscribe,
  getSnapshot,
  pause,
  resume,
  close,
};
