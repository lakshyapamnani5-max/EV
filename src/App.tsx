import React from 'react';
import { ErpProvider } from './contexts/ErpContext';
import { AppRouter } from './routes/AppRouter';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ErpErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'Unexpected application error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
          <div className="bg-white rounded-xl border border-[#E5E7EB] p-6 max-w-md w-full space-y-3">
            <h1 className="font-display text-base font-semibold text-[#171717]">
              Something went wrong
            </h1>
            <p className="text-xs text-[#737373]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-[#F57C00] text-white text-xs font-medium cursor-pointer"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <ErpErrorBoundary>
      <ErpProvider>
        <AppRouter />
      </ErpProvider>
    </ErpErrorBoundary>
  );
}
