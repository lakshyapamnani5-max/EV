import React, { useState } from 'react';
import { Download, Smartphone, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../../hooks/usePWAInstall';

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#FED7AA] bg-[#FFF7ED] text-[#C2410C] hover:bg-[#FFEDD5] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#E5E7EB] bg-white text-[#171717] hover:bg-[#F8FAFC] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
        >
          <Smartphone className="h-3.5 w-3.5 text-[#F57C00] shrink-0" />
          <span>Install on iOS</span>
        </button>

        {showGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
            <div className="w-full max-w-sm rounded-xl bg-white border border-[#E5E7EB] p-6 shadow-xl">
              <h3 className="font-display text-base font-semibold text-[#171717]">
                Install VoltEdge ERP on iPhone / iPad
              </h3>
              <ol className="mt-3 space-y-2 text-xs text-[#525252] list-decimal pl-4">
                <li>
                  Tap the <strong className="text-[#171717]">Share</strong> icon in Safari&apos;s
                  bottom toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-[#171717]">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-[#171717]">Add</strong> to launch VoltEdge ERP full
                  screen like a native app.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full h-9 rounded-lg bg-[#F57C00] text-white text-xs font-medium hover:bg-[#E65100] cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-[60] flex items-center gap-2 rounded-lg bg-[#D97706] px-3.5 py-2 text-xs font-medium text-white shadow-lg no-print"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>Offline Mode — Viewing cached data until reconnected.</span>
    </div>
  );
}
