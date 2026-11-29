import React, { useRef, useState } from 'react';
import { Header, type ActiveView } from './components/Header';
import { StudioWorkspace } from './components/StudioWorkspace';
import { ApiExplorer } from './components/ApiExplorer';
import type { PhotoSlot, StitchResult } from './types/panorama';
import { fileToPhotoSlot } from './utils/clientStitcher';

const MAX_PHOTOS = 5;

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('studio');
  const [photos, setPhotos] = useState<PhotoSlot[]>([]);
  const [stitchResult, setStitchResult] = useState<StitchResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSelectView = (view: ActiveView, anchorId?: string) => {
    setActiveView(view);
    if (anchorId) {
      setTimeout(() => {
        document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    }
  };

  const handleAddFiles = async (fileList: FileList | null) => {
    const files = Array.from(fileList ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;

    const remaining = MAX_PHOTOS - photos.length;
    if (remaining <= 0) {
      setUploadError('All 5 slots are full. Remove a frame before adding another.');
      return;
    }

    setUploadError(null);
    const toProcess = files.slice(0, remaining);
    try {
      const loaded = await Promise.all(toProcess.map((file) => fileToPhotoSlot(file)));
      setPhotos((prev) => [...prev, ...loaded]);
      setActiveView('studio');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to load image file.');
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const triggerUpload = () => {
    setActiveView('studio');
    fileInputRef.current?.click();
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="hidden"
        onChange={(e) => void handleAddFiles(e.target.files)}
      />

      <Header
        activeView={activeView}
        onSelectView={handleSelectView}
        onTriggerUpload={triggerUpload}
      />

      {uploadError && (
        <div className="mx-auto mt-4 w-full max-w-6xl px-6">
          <div className="rounded-lg border border-rose-900/70 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-300">
            {uploadError}
          </div>
        </div>
      )}

      <div className="flex-1">
        {activeView === 'studio' ? (
          <StudioWorkspace
            photos={photos}
            setPhotos={setPhotos}
            onAddFiles={handleAddFiles}
            onOpenUploadPicker={triggerUpload}
            stitchResult={stitchResult}
            setStitchResult={setStitchResult}
            onOpenApiWithPayload={() => handleSelectView('api')}
          />
        ) : (
          <ApiExplorer
            photos={photos}
            setPhotos={setPhotos}
            stitchResult={stitchResult}
          />
        )}
      </div>

      <footer className="border-t border-zinc-900 py-6 mt-12">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 text-xs text-zinc-500">
          <span>Panorama Studio API</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => handleSelectView('studio')}
              className="hover:text-zinc-300 transition-colors cursor-pointer"
            >
              Stitch Studio
            </button>
            <button
              type="button"
              onClick={() => handleSelectView('api')}
              className="hover:text-zinc-300 transition-colors cursor-pointer"
            >
              API Explorer
            </button>
            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-zinc-300 transition-colors"
            >
              OpenAPI Spec
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
