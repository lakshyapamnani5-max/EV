import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, QrCode } from 'lucide-react';
import { buildUpiPaymentUri } from '../../services/admin/provisioning';
import { formatINR } from '../../utils/format';

interface UpiQrCodeProps {
  upiId: string;
  payeeName: string;
  amount?: number;
  note?: string;
  size?: number;
  compact?: boolean;
}

export function UpiQrCode({
  upiId,
  payeeName,
  amount,
  note,
  size = 192,
  compact = false,
}: UpiQrCodeProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [upiUri, setUpiUri] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const trimmed = String(upiId || '').trim();
    if (!trimmed || !trimmed.includes('@')) {
      setDataUrl('');
      setUpiUri('');
      setError(null);
      return;
    }

    try {
      let uri: string;
      if (amount !== undefined && amount > 0) {
        uri = buildUpiPaymentUri({
          upiId: trimmed,
          payeeName: payeeName || 'Drona EV ERP',
          amount,
          note: note || 'EV ERP Subscription',
        });
      } else {
        const query = new URLSearchParams({
          pa: trimmed.toLowerCase(),
          pn: (payeeName || 'Drona EV ERP').trim().slice(0, 60),
          cu: 'INR',
        });
        uri = `upi://pay?${query.toString()}`;
      }
      setUpiUri(uri);
      setError(null);

      QRCode.toDataURL(uri, {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#171717',
          light: '#FFFFFF',
        },
      })
        .then((url) => {
          if (active) setDataUrl(url);
        })
        .catch(() => {
          if (active) setError('Could not render UPI QR code.');
        });
    } catch (err) {
      if (active) {
        setDataUrl('');
        setUpiUri('');
        setError((err as Error).message);
      }
    }

    return () => {
      active = false;
    };
  }, [upiId, payeeName, amount, note, size]);

  const handleCopyUpi = async () => {
    try {
      await navigator.clipboard.writeText(upiId.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (error) {
    return (
      <div className="p-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-xs text-[#991B1B]">
        {error}
      </div>
    );
  }

  if (!dataUrl) {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] text-[#737373] p-4"
        style={{ width: compact ? 120 : size, height: compact ? 120 : size }}
      >
        <QrCode className="h-7 w-7 opacity-40" />
        <span className="text-[11px] mt-1.5 text-center">Enter UPI ID</span>
      </div>
    );
  }

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1.5 shrink-0">
        <div className="p-1.5 bg-white rounded-lg border border-[#E5E7EB]">
          <img
            src={dataUrl}
            alt={`UPI QR code for ${upiId}`}
            width={size}
            height={size}
            className="block rounded"
          />
        </div>
        <span className="text-[11px] font-mono text-[#525252]">{upiId}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center bg-white rounded-xl border border-[#E5E7EB] p-4 space-y-2.5">
      <div className="text-center">
        <p className="text-xs font-semibold text-[#171717]">{payeeName || 'Drona EV ERP'}</p>
        {amount !== undefined && amount > 0 && (
          <p className="text-lg font-bold text-[#F57C00] num-cell mt-0.5">{formatINR(amount)}</p>
        )}
      </div>

      <div className="p-2 bg-white rounded-lg border border-[#E5E7EB]">
        <img
          src={dataUrl}
          alt={`Scan to pay ${amount ? formatINR(amount) : ''} to ${upiId}`}
          width={size}
          height={size}
          className="block"
        />
      </div>

      <div className="flex items-center gap-2 text-xs">
        <span className="font-mono font-medium text-[#171717]">{upiId}</span>
        <button
          type="button"
          onClick={handleCopyUpi}
          aria-label="Copy UPI ID"
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F57C00] hover:underline cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-[#16A34A]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>

      {upiUri && (
        <a
          href={upiUri}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#525252] hover:text-[#171717]"
        >
          <ExternalLink className="h-3 w-3" />
          <span>Open in UPI App</span>
        </a>
      )}
    </div>
  );
}
