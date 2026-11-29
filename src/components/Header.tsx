import React from 'react';

export type ActiveView = 'studio' | 'api';

interface HeaderProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView, anchorId?: string) => void;
  onTriggerUpload: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeView,
  onSelectView,
  onTriggerUpload,
}) => {
  return (
    <header className="border-b border-zinc-800 bg-zinc-950/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
        <a
          href="#studio"
          onClick={(e) => {
            e.preventDefault();
            onSelectView('studio');
          }}
          className="font-display text-lg font-semibold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm"
        >
          Panorama Studio
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
          <button
            type="button"
            onClick={() => onSelectView('studio')}
            className={`whitespace-nowrap shrink-0 transition-colors duration-150 pb-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm ${
              activeView === 'studio'
                ? 'text-zinc-100 underline underline-offset-8 decoration-amber-400 decoration-2'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            Stitch Studio
          </button>
          <button
            type="button"
            onClick={() => onSelectView('api')}
            className={`whitespace-nowrap shrink-0 transition-colors duration-150 pb-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm ${
              activeView === 'api'
                ? 'text-zinc-100 underline underline-offset-8 decoration-amber-400 decoration-2'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            API Explorer
          </button>
          <button
            type="button"
            onClick={() => onSelectView('api', 'endpoint-catalog')}
            className="whitespace-nowrap shrink-0 text-zinc-400 hover:text-zinc-100 transition-colors duration-150 pb-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm"
          >
            Endpoints
          </button>
          <a
            href="/api/v1/openapi.json"
            target="_blank"
            rel="noopener noreferrer"
            className="whitespace-nowrap shrink-0 text-zinc-400 hover:text-zinc-100 transition-colors duration-150 pb-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm"
          >
            OpenAPI JSON
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onTriggerUpload}
            className="whitespace-nowrap shrink-0 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-zinc-950 transition-colors duration-150 hover:bg-amber-300 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950"
          >
            Upload Photos
          </button>
        </div>
      </div>

      <div className="flex md:hidden items-center gap-6 border-t border-zinc-900 px-6 py-2.5 text-xs font-medium">
        <button
          type="button"
          onClick={() => onSelectView('studio')}
          className={`whitespace-nowrap shrink-0 cursor-pointer ${
            activeView === 'studio' ? 'text-amber-400' : 'text-zinc-400'
          }`}
        >
          Stitch Studio
        </button>
        <button
          type="button"
          onClick={() => onSelectView('api')}
          className={`whitespace-nowrap shrink-0 cursor-pointer ${
            activeView === 'api' ? 'text-amber-400' : 'text-zinc-400'
          }`}
        >
          API Explorer
        </button>
        <a
          href="/api/v1/openapi.json"
          target="_blank"
          rel="noopener noreferrer"
          className="whitespace-nowrap shrink-0 text-zinc-400"
        >
          OpenAPI JSON
        </a>
      </div>
    </header>
  );
};
