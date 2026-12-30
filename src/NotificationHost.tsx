/**
 * Rendering half of the notification system (see `notifications.ts` for the store
 * and the Ant Design style API). Mount `<NotificationHost />` once at the app
 * root: it subscribes to the store and paints each placement's stack in a fixed
 * corner, above every panel.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import {
  NOTIFICATION_Z_INDEX,
  notificationStore,
  type Notice,
  type NotificationPlacement,
  type NotificationType,
} from './notifications';
import './notifications.css';

const PLACEMENTS: NotificationPlacement[] = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'];

function NoticeIcon({ type }: { type: NotificationType }) {
  if (type === 'success') return <CheckCircle2 className="notice-icon is-success" size={20} aria-hidden />;
  if (type === 'error') return <XCircle className="notice-icon is-error" size={20} aria-hidden />;
  if (type === 'warning') return <AlertTriangle className="notice-icon is-warning" size={20} aria-hidden />;
  return <Info className="notice-icon is-info" size={20} aria-hidden />;
}

function NoticeCard({ notice }: { notice: Notice }) {
  const { id, type, message, description, onClick, btn, className } = notice;
  const handleClose = useCallback(() => notificationStore.close(id), [id]);
  return (
    <div
      className={`notice-card is-${type}${className ? ` ${className}` : ''}${onClick ? ' is-clickable' : ''}`}
      role={type === 'error' ? 'alert' : 'status'}
      aria-live={type === 'error' ? 'assertive' : 'polite'}
      onMouseEnter={() => notice.pauseOnHover && notificationStore.pause(id)}
      onMouseLeave={() => notice.pauseOnHover && notificationStore.resume(id)}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      tabIndex={onClick ? 0 : undefined}
    >
      <NoticeIcon type={type} />
      <div className="notice-body">
        <div className="notice-message">{message}</div>
        {description ? <div className="notice-description">{description}</div> : null}
        {btn ? (
          <div className="notice-actions">
            <button
              type="button"
              className="notice-btn"
              onClick={(event) => {
                event.stopPropagation();
                btn.onClick();
              }}
            >
              {btn.label}
            </button>
          </div>
        ) : null}
      </div>
      <button type="button" className="notice-close" aria-label="关闭通知" onClick={handleClose}>
        <X size={14} />
      </button>
    </div>
  );
}

/** Mounted once, outside the routed views, so switching pages never drops an alarm. */
export function NotificationHost() {
  const items = useSyncExternalStore(notificationStore.subscribe, notificationStore.getSnapshot);
  return (
    <>
      {PLACEMENTS.map((placement) => {
        const list = items.filter((notice) => notice.placement === placement);
        if (!list.length) return null;
        return (
          <div
            key={placement}
            className={`notification-stack is-${placement}`}
            style={{ zIndex: NOTIFICATION_Z_INDEX }}
            aria-label="通知"
          >
            {list.map((notice) => (
              <NoticeCard key={notice.id} notice={notice} />
            ))}
          </div>
        );
      })}
    </>
  );
}

export default NotificationHost;
