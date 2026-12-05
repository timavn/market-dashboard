import React from 'react';
import DashboardWorkspaceWindow from './DashboardWorkspaceWindow';

// The Performance / Research window opened from the dock.
export default function DashboardRecordsPanel({ recordsView, getSidebarPanelZIndex, children }) {
  const open = Boolean(recordsView);
  return (
    <DashboardWorkspaceWindow
      size="standard"
      aria-label={recordsView?.section === 'research' ? 'Research' : 'Performance'}
      manageFocus
      active={open}
      data-testid="records-panel"
      className="dashboard-side-panel dashboard-side-panel--records"
      style={{ zIndex: getSidebarPanelZIndex('records', open) }}
    >
      {children}
    </DashboardWorkspaceWindow>
  );
}
