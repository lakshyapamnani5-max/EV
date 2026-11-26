import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router-dom';
import { Zap, ShieldCheck, ArrowRight, KeyRound } from 'lucide-react';
import { loginSchema } from '../../schemas';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { Button, Card, Input, Label } from '../../components/ui/primitives';
import { PWAInstallButton } from '../../components/ui/PWAControls';

type LoginFormValues = {
  email: string;
  password: string;
};

export function LoginPage() {
  const { login, demoLogin, loading } = useErp();
  const navigate = useNavigate();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [forgotMode, setForgotMode] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: 'owner@voltedge-ev.in',
      password: '',
    },
  });

  const onSubmit = async (values: LoginFormValues) => {
    setErrorMsg(null);
    try {
      await login(values.email, values.password);
      navigate('/dashboard');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleSandboxSignIn = async (role: 'owner' | 'manager' | 'cashier' | 'accountant') => {
    setErrorMsg(null);
    try {
      await demoLogin(role);
      navigate('/dashboard');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setResetMessage(null);
    try {
      const res = await erpClient.requestPasswordReset(resetEmail);
      setResetMessage(res.message);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 lg:p-8">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left: Dealership Value Summary */}
        <div className="lg:col-span-5 flex flex-col justify-between py-4">
          <div>
            <div className="flex items-center gap-3 mb-8">
              <div className="h-10 w-10 rounded-xl bg-[#F57C00] text-white flex items-center justify-center">
                <Zap className="h-5 w-5" />
              </div>
              <span className="font-display text-xl font-bold tracking-tight text-[#171717]">
                VoltEdge EV ERP
              </span>
            </div>

            <h1 className="font-display text-3xl font-bold tracking-tight text-[#171717] leading-tight text-balance">
              Simple daily operations for your EV dealership.
            </h1>
            <p className="text-sm text-[#737373] mt-4 leading-relaxed">
              Manage electric two-wheelers by chassis and motor number, spare parts stock, GST
              billing, party ledgers, cash &amp; bank accounts, and automated double-entry
              accounting from one workspace.
            </p>
          </div>

          <div className="mt-10 pt-6 border-t border-[#E5E7EB] space-y-3 text-xs text-[#525252]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#16A34A] shrink-0" />
              <span>Private staff access only — public registration is disabled.</span>
            </div>
            <p className="text-[#737373]">
              Firebase Authentication &amp; Realtime Database architecture with per-ID login limits
              and automated accounting.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => navigate('/admin')}
                className="text-xs font-semibold text-[#F57C00] hover:underline cursor-pointer"
              >
                Open Admin Account Provisioning Portal →
              </button>
              <PWAInstallButton compact />
            </div>
          </div>
        </div>

        {/* Right: Login Card */}
        <div className="lg:col-span-7">
          <Card className="p-6 lg:p-8">
            {!forgotMode ? (
              <>
                <div className="mb-6">
                  <h2 className="font-display text-xl font-semibold text-[#171717]">
                    Sign in to your dealership
                  </h2>
                  <p className="text-xs text-[#737373] mt-1">
                    Enter your staff email and password issued by the business owner.
                  </p>
                </div>

                {errorMsg && (
                  <div
                    role="alert"
                    className="mb-5 px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
                  >
                    {errorMsg}
                  </div>
                )}

                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                  <div>
                    <Label htmlFor="login-email">Email Address</Label>
                    <Input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      placeholder="owner@voltedge-ev.in"
                      {...register('email')}
                    />
                    {errors.email && (
                      <p className="text-xs text-[#DC2626] mt-1">{errors.email.message}</p>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <Label htmlFor="login-password" className="mb-0">
                        Password
                      </Label>
                      <button
                        type="button"
                        onClick={() => {
                          setForgotMode(true);
                          setErrorMsg(null);
                        }}
                        className="text-xs font-medium text-[#F57C00] hover:underline cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <Input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      {...register('password')}
                    />
                    {errors.password && (
                      <p className="text-xs text-[#DC2626] mt-1">{errors.password.message}</p>
                    )}
                  </div>

                  <Button type="submit" className="w-full h-11" disabled={loading}>
                    <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </form>

                <div className="mt-7 pt-6 border-t border-[#E5E7EB]">
                  <p className="text-xs font-semibold text-[#171717]">
                    Preview Sandbox Quick Access
                  </p>
                  <p className="text-xs text-[#737373] mt-1 mb-3">
                    Connected to Firebase RTDB project{' '}
                    <code className="font-mono text-[#171717]">evdealership-87f07</code>. Sign in
                    above with a Firebase Auth staff account, or explore role permissions instantly
                    in the preview sandbox:
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={() => handleSandboxSignIn('owner')}
                    >
                      Enter as Owner
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={() => handleSandboxSignIn('manager')}
                    >
                      Enter as Manager
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={() => handleSandboxSignIn('cashier')}
                    >
                      Enter as Cashier
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={() => handleSandboxSignIn('accountant')}
                    >
                      Enter as Accountant
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="mb-6">
                  <div className="h-10 w-10 rounded-lg bg-[#FFF7ED] text-[#F57C00] flex items-center justify-center mb-3">
                    <KeyRound className="h-5 w-5" />
                  </div>
                  <h2 className="font-display text-xl font-semibold text-[#171717]">
                    Reset your password
                  </h2>
                  <p className="text-xs text-[#737373] mt-1">
                    Enter your registered staff email to request a password reset link.
                  </p>
                </div>

                {errorMsg && (
                  <div className="mb-4 px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
                    {errorMsg}
                  </div>
                )}
                {resetMessage && (
                  <div className="mb-4 px-4 py-3 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
                    {resetMessage}
                  </div>
                )}

                <form onSubmit={handleForgotSubmit} className="space-y-4">
                  <div>
                    <Label htmlFor="reset-email">Staff Email</Label>
                    <Input
                      id="reset-email"
                      type="email"
                      required
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="owner@voltedge-ev.in"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <Button type="submit" className="flex-1">
                      Send Reset Link
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setForgotMode(false);
                        setErrorMsg(null);
                        setResetMessage(null);
                      }}
                    >
                      Back to Login
                    </Button>
                  </div>
                </form>
              </>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
