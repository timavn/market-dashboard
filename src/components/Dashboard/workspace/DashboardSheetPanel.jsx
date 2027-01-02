import React from 'react';
import DashboardWorkspaceWindow from './DashboardWorkspaceWindow';

// The Brief and the Portfolio sheet, each opened from the dock in its own wide window.
export default function DashboardSheetPanel({ name, label, active, getSidebarPanelZIndex, children }) {
  return (
    <DashboardWorkspaceWindow
      size="wide"
      aria-label={label}
      manageFocus
      active={active}
      data-testid={`${name}-sheet-panel`}
      className="dashboard-side-panel dashboard-side-panel--sheet"
      style={{ zIndex: getSidebarPanelZIndex(name, active) }}
    >
      {children}
    </DashboardWorkspaceWindow>
  );
}
