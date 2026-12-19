import React from 'react';
import DashboardWorkspaceWindow from './DashboardWorkspaceWindow';

// The Futures sheet opened from the dock.
export default function DashboardFuturesPanel({ showFutures, getSidebarPanelZIndex, children }) {
  return (
    <DashboardWorkspaceWindow
      size="wide"
      aria-label="Futures"
      manageFocus
      active={showFutures}
      data-testid="futures-panel"
      className="dashboard-side-panel dashboard-side-panel--futures"
      style={{ zIndex: getSidebarPanelZIndex('futures', showFutures) }}
    >
      {children}
    </DashboardWorkspaceWindow>
  );
}
