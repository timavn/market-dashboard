import React from 'react';
import DashboardWorkspaceWindow from './DashboardWorkspaceWindow';

// The exposure tree opened from the dock.
export default function DashboardTreePanel({ showTree, getSidebarPanelZIndex, children }) {
  return (
    <DashboardWorkspaceWindow
      size="wide"
      aria-label="Tree"
      manageFocus
      active={showTree}
      data-testid="tree-panel"
      className="dashboard-side-panel dashboard-side-panel--tree"
      style={{ zIndex: getSidebarPanelZIndex('tree', showTree) }}
    >
      {children}
    </DashboardWorkspaceWindow>
  );
}
