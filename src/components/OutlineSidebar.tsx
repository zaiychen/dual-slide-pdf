import { useEffect, useMemo, useRef, useState } from 'react';
import type { OutlineNode } from '../types/reader';

interface OutlineSidebarProps {
  open: boolean;
  isLoading: boolean;
  outline: OutlineNode[];
  currentPage: number;
  toolbarPinned: boolean;
  onSelect: (node: OutlineNode) => void;
  onClose: () => void;
}

function findActiveNodeId(nodes: OutlineNode[], currentPage: number): string | null {
  let bestId: string | null = null;
  let bestPage = -1;

  const walk = (list: OutlineNode[]) => {
    for (const node of list) {
      if (node.pageNumber !== null && node.pageNumber <= currentPage && node.pageNumber >= bestPage) {
        bestPage = node.pageNumber;
        bestId = node.id;
      }
      if (node.items.length > 0) {
        walk(node.items);
      }
    }
  };
  walk(nodes);
  return bestId;
}

export function OutlineSidebar({
  open,
  isLoading,
  outline,
  currentPage,
  toolbarPinned,
  onSelect,
  onClose,
}: OutlineSidebarProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  // Reset collapse state when a new outline arrives
  useEffect(() => {
    setCollapsed(new Set());
  }, [outline]);

  const activeNodeId = useMemo(
    () => findActiveNodeId(outline, currentPage),
    [outline, currentPage]
  );

  // Scroll active chapter gently into view when opening the sidebar
  useEffect(() => {
    if (open && activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeNodeId]);

  if (!open) return null;

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNodes = (nodes: OutlineNode[], depth: number) =>
    nodes.map((node) => {
      const hasChildren = node.items.length > 0;
      const isCollapsed = collapsed.has(node.id);
      const isActive = node.id === activeNodeId;

      return (
        <div key={node.id} className="toc-branch">
          <div className={`toc-row ${isActive ? 'is-active' : ''}`} style={{ paddingLeft: `${8 + depth * 14}px` }}>
            {hasChildren ? (
              <button
                type="button"
                className="toc-chevron"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCollapse(node.id);
                }}
                aria-label={isCollapsed ? '展开章节' : '收起章节'}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            ) : (
              <span className="toc-chevron-spacer" />
            )}

            <button
              ref={isActive ? activeItemRef : undefined}
              type="button"
              className="toc-item-btn"
              onClick={() => onSelect(node)}
              title={node.title}
            >
              <span className="toc-item-title">{node.title}</span>
              {node.pageNumber !== null && (
                <span className="toc-item-page">{node.pageNumber}</span>
              )}
            </button>
          </div>

          {hasChildren && !isCollapsed && renderNodes(node.items, depth + 1)}
        </div>
      );
    });

  return (
    <aside
      className={`outline-sidebar ${toolbarPinned ? 'has-pinned-toolbar' : 'is-fullscreen'}`}
      aria-label="文档目录大纲"
    >
      <div className="outline-header">
        <span className="outline-title">目录大纲</span>
        <button
          type="button"
          className="outline-close"
          onClick={onClose}
          title="关闭目录 (Cmd/Ctrl+B)"
          aria-label="关闭目录"
        >
          ×
        </button>
      </div>

      <div className="outline-body">
        {isLoading && <div className="outline-empty">正在读取目录…</div>}
        {!isLoading && outline.length === 0 && (
          <div className="outline-empty">该 PDF 不包含目录大纲</div>
        )}
        {!isLoading && outline.length > 0 && renderNodes(outline, 0)}
      </div>
    </aside>
  );
}
