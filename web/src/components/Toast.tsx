import { Icon } from "./Icons";

export type ToastState = {
  id: number;
  tone: "success" | "warning" | "neutral";
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

type ToastProps = {
  toast: ToastState;
  onClose: () => void;
};

export function Toast({ toast, onClose }: ToastProps) {
  return (
    <div className={`toast toast--${toast.tone}`} role="status" aria-live="polite">
      <span className="toast__icon">
        <Icon name={toast.tone === "success" ? "check" : toast.tone === "warning" ? "alert" : "spark"} size={17} />
      </span>
      <div className="toast__content">
        <strong>{toast.title}</strong>
        <span>{toast.message}</span>
      </div>
      {toast.actionLabel && toast.onAction ? (
        <button className="toast__action" type="button" onClick={toast.onAction}>
          {toast.actionLabel}
        </button>
      ) : null}
      <button className="toast__close" type="button" aria-label="关闭提示" onClick={onClose}>
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}
