'use client';

import React from 'react';

interface MainContentProps {
  children: React.ReactNode;
}

const MainContent: React.FC<MainContentProps> = ({ children }) => {
  // Follows the sidebar's width through one variable (plan PS2)
  return (
    <main
      className="flex-1 min-w-0 overflow-hidden"
      style={{ marginLeft: 'var(--sidebar-width, 4rem)' }}
    >
      <div className="pl-8 min-w-0 w-full max-w-full overflow-hidden">
        {children}
      </div>
    </main>
  );
};

export default MainContent;
