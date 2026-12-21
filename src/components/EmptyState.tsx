import type { RecentFile } from '../types/reader';

interface EmptyStateProps {
  recentFiles: RecentFile[];
  isDragging: boolean;
  isLoading: boolean;
  error: string | null;
  toolbarPinned: boolean;
  onOpenDialog: () => void;
  onOpenRecent: (filePath: string) => void;
  onRemoveRecent: (filePath: string) => void;
}

export function EmptyState({
  recentFiles,
  isDragging,
  isLoading,
  error,
  toolbarPinned,
  onOpenDialog,
  onOpenRecent,
  onRemoveRecent,
}: EmptyStateProps) {
  return (
    <main className={`empty-state ${toolbarPinned ? 'has-pinned-toolbar' : 'is-fullscreen'}`}>
      <div className={`empty-card ${isDragging ? 'is-dragging' : ''}`}>
        <div className="empty-preview" aria-hidden="true">
          <div className="preview-sheet">
            <span>1</span>
          </div>
          <div className="preview-arrow">⇄</div>
          <div className="preview-sheet is-offset">
            <span>2</span>
          </div>
        </div>

        <h1 className="empty-title">DualSlide PDF</h1>

        <button
          type="button"
          className="open-cta"
          onClick={onOpenDialog}
          disabled={isLoading}
        >
          {isLoading ? '正在加载 PDF…' : '打开 PDF 文件'}
        </button>

        <p className="empty-hint">或直接将 PDF 拖入此窗口（快捷键 Cmd/Ctrl + O）</p>

        {error && <div className="empty-error">{error}</div>}

        {recentFiles.length > 0 && (
          <section className="recent-section" aria-label="最近打开的文件">
            <h2 className="recent-heading">最近打开</h2>
            <ul className="recent-list">
              {recentFiles.map((item) => (
                <li key={item.path} className="recent-item">
                  <button
                    type="button"
                    className="recent-open-btn"
                    onClick={() => onOpenRecent(item.path)}
                    disabled={isLoading}
                    title={item.path}
                  >
                    <span className="recent-name">{item.name}</span>
                    <span className="recent-path">{item.path}</span>
                  </button>
                  <button
                    type="button"
                    className="recent-remove-btn"
                    onClick={() => onRemoveRecent(item.path)}
                    title="从最近列表移除"
                    aria-label={`移除 ${item.name}`}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
