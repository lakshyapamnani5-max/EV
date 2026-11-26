import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Plus, ShieldCheck, Upload } from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient, getSessionMode } from '../../services/database/client';
import { firebaseConfig } from '../../services/firebase/config';
import {
  DEFAULT_BRANCH_ID,
  INDIAN_STATES,
  ROLE_DEFAULT_PERMISSIONS,
  ROLE_LABELS,
} from '../../constants';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { downloadCSV, formatDateTimeIN, generateId, todayISO } from '../../utils/format';
import type { BusinessDatabaseState, ModuleKey, UserRole } from '../../types';

const MODULE_KEYS: ModuleKey[] = [
  'dashboard',
  'billing',
  'stock',
  'purchases',
  'parties',
  'money',
  'reports',
  'settings',
];

export function SettingsPage() {
  const { state, user, setStateDirectly, notify } = useErp();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'business' | 'users' | 'opening' | 'audit'>('business');
  const [submitting, setSubmitting] = useState(false);

  const primaryBranch = state?.branches[DEFAULT_BRANCH_ID];

  const [profileForm, setProfileForm] = useState({
    businessName: state?.profile.businessName || '',
    address: state?.profile.address || '',
    mobile: state?.profile.mobile || '',
    email: state?.profile.email || '',
    gstin: state?.profile.gstin || '',
    stateCode: state?.profile.stateCode || '27',
    branchName: primaryBranch?.branchName || '',
    branchAddress: primaryBranch?.address || '',
    branchContact: primaryBranch?.contactNumber || '',
    financialYear: state?.settings.financialYear || '2026-27',
    gstInvoicePrefix: state?.settings.gstInvoicePrefix || 'VE-GST-2627',
    nonGstInvoicePrefix: state?.settings.nonGstInvoicePrefix || 'VE-NG-2627',
    purchasePrefix: state?.settings.purchasePrefix || 'VE-PUR-2627',
  });

  // Add Staff Modal
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [newUser, setNewUser] = useState({
    name: '',
    email: '',
    mobile: '',
    password: '',
    role: 'sales_executive' as Exclude<UserRole, 'owner'>,
  });

  // Opening Balance Importer
  const [openDate, setOpenDate] = useState(todayISO());
  const [openCash, setOpenCash] = useState('0');
  const [openBank, setOpenBank] = useState('0');
  const [csvText, setCsvText] = useState('');
  const [previewRows, setPreviewRows] = useState<
    Array<{
      name: string;
      sku: string;
      category: string;
      brand: string;
      hsnCode: string;
      gstRate: number;
      unit: 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';
      purchasePrice: number;
      sellingPrice: number;
      availableQty: number;
      minStock: number;
    }>
  >([]);

  const auditLogs = useMemo(() => {
    if (!state) return [];
    return Object.values(state.auditLogs)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
  }, [state]);

  if (!state || !user) return null;

  const isOwner = user.role === 'owner';

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === profileForm.stateCode);
      const res = (await erpClient.updateSettings({
        profile: {
          businessName: profileForm.businessName,
          address: profileForm.address,
          mobile: profileForm.mobile,
          email: profileForm.email,
          gstin: profileForm.gstin,
          state: st?.name || state.profile.state,
          stateCode: profileForm.stateCode,
        },
        branch: {
          branchName: profileForm.branchName,
          address: profileForm.branchAddress,
          contactNumber: profileForm.branchContact,
          gstin: profileForm.gstin,
        },
        settings: {
          financialYear: profileForm.financialYear,
          gstInvoicePrefix: profileForm.gstInvoicePrefix,
          nonGstInvoicePrefix: profileForm.nonGstInvoicePrefix,
          purchasePrefix: profileForm.purchasePrefix,
        },
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', 'Business profile, branch, and invoice settings saved.');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.createUser({
        ...newUser,
        permissions: ROLE_DEFAULT_PERMISSIONS[newUser.role],
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Staff account created for ${newUser.name}.`);
      setAddUserOpen(false);
      setNewUser({ name: '', email: '', mobile: '', password: '', role: 'sales_executive' });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleUserStatus = async (uid: string, current: 'active' | 'inactive') => {
    try {
      const res = (await erpClient.updateUser(uid, {
        status: current === 'active' ? 'inactive' : 'active',
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('info', 'User account status updated.');
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleTogglePermission = async (uid: string, mod: ModuleKey, nextVal: boolean) => {
    try {
      const res = (await erpClient.updateUser(uid, {
        permissions: { [mod]: nextVal },
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleParseSpareCsv = () => {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setPreviewRows([]);
      return;
    }
    const parsed = lines
      .filter((l) => !l.toLowerCase().startsWith('name,'))
      .map((line) => {
        const [name, sku, category, brand, hsn, gst, unit, cost, sell, qty, min] = line
          .split(',')
          .map((c) => c.trim());
        return {
          name: name || 'Unnamed Part',
          sku: (sku || '').toUpperCase(),
          category: category || 'General',
          brand: brand || 'OEM',
          hsnCode: hsn || '87141090',
          gstRate: Number(gst || 18),
          unit: (unit as 'Piece') || 'Piece',
          purchasePrice: Number(cost || 0),
          sellingPrice: Number(sell || 0),
          availableQty: Number(qty || 0),
          minStock: Number(min || 5),
        };
      });
    setPreviewRows(parsed);
    notify('info', `Validated ${parsed.length} spare part rows for preview.`);
  };

  const handleCommitOpening = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.importOpeningBalances({
        operationId: generateId('op_open'),
        date: openDate,
        openingCash: Number(openCash || 0),
        openingBank: Number(openBank || 0),
        spareParts: previewRows,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', 'Opening balances & stock committed with balanced opening journals.');
      setOpenCash('0');
      setOpenBank('0');
      setCsvText('');
      setPreviewRows([]);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetWorkspace = async (mode: 'clean' | 'demo') => {
    setSubmitting(true);
    try {
      const res = (await erpClient.resetWorkspace(mode)) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        mode === 'clean'
          ? 'Switched to clean zero-balance workspace ready for real opening balances.'
          : 'Restored balanced preview sandbox dataset.'
      );
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <SegmentedTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'business', label: 'Business & Branch' },
          { id: 'users', label: 'Users & Roles', count: Object.keys(state.users).length },
          { id: 'opening', label: 'Opening Balance Import' },
          { id: 'audit', label: 'Audit Logs', count: Object.keys(state.auditLogs).length },
        ]}
      />

      {tab === 'business' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <Card className="lg:col-span-8 p-6">
            <form onSubmit={handleSaveSettings} className="space-y-6">
              <div>
                <h2 className="font-display text-base font-semibold text-[#171717]">
                  Business Profile &amp; GST Registration
                </h2>
                <p className="text-xs text-[#737373] mt-0.5">
                  Printed on all GST Tax Invoices and financial statements.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="set-bname">Business Name</Label>
                  <Input
                    id="set-bname"
                    value={profileForm.businessName}
                    onChange={(e) =>
                      setProfileForm({ ...profileForm, businessName: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label htmlFor="set-gstin">GSTIN (15 chars)</Label>
                  <Input
                    id="set-gstin"
                    className="font-mono uppercase"
                    value={profileForm.gstin}
                    onChange={(e) => setProfileForm({ ...profileForm, gstin: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="set-mob">Mobile</Label>
                  <Input
                    id="set-mob"
                    value={profileForm.mobile}
                    onChange={(e) => setProfileForm({ ...profileForm, mobile: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="set-email">Email</Label>
                  <Input
                    id="set-email"
                    type="email"
                    value={profileForm.email}
                    onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="set-addr">Registered Address</Label>
                  <Input
                    id="set-addr"
                    value={profileForm.address}
                    onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="set-state">Home State (CGST/SGST Base)</Label>
                  <Select
                    id="set-state"
                    value={profileForm.stateCode}
                    onChange={(e) => setProfileForm({ ...profileForm, stateCode: e.target.value })}
                  >
                    {INDIAN_STATES.map((st) => (
                      <option key={st.code} value={st.code}>
                        {st.name} ({st.code})
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="set-fy">Financial Year</Label>
                  <Input
                    id="set-fy"
                    value={profileForm.financialYear}
                    onChange={(e) =>
                      setProfileForm({ ...profileForm, financialYear: e.target.value })
                    }
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-[#E5E7EB] space-y-4">
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  Primary Branch &amp; Invoice Numbering (V1 Single Branch)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <Label htmlFor="set-brname">Branch Name</Label>
                    <Input
                      id="set-brname"
                      value={profileForm.branchName}
                      onChange={(e) =>
                        setProfileForm({ ...profileForm, branchName: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="set-gstpre">GST Invoice Prefix</Label>
                    <Input
                      id="set-gstpre"
                      className="font-mono"
                      value={profileForm.gstInvoicePrefix}
                      onChange={(e) =>
                        setProfileForm({ ...profileForm, gstInvoicePrefix: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="set-ngpre">Non-GST Prefix</Label>
                    <Input
                      id="set-ngpre"
                      className="font-mono"
                      value={profileForm.nonGstInvoicePrefix}
                      onChange={(e) =>
                        setProfileForm({ ...profileForm, nonGstInvoicePrefix: e.target.value })
                      }
                    />
                  </div>
                </div>
              </div>

              <Button type="submit" disabled={submitting || !isOwner}>
                {submitting ? 'Saving...' : 'Save Business Settings'}
              </Button>
            </form>
          </Card>

          {/* Firebase RTDB Connection & Workspace Controls */}
          <Card className="lg:col-span-4 p-6 space-y-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#16A34A]" />
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Firebase Realtime Database
              </h3>
            </div>
            <div className="space-y-1.5 text-xs text-[#525252]">
              <p>
                Project ID:{' '}
                <span className="font-mono text-[#171717]">{firebaseConfig.projectId}</span>
              </p>
              <p className="break-all">
                RTDB URL:{' '}
                <span className="font-mono text-[#171717]">{firebaseConfig.databaseURL}</span>
              </p>
              <p>
                Active Session:{' '}
                <span className="font-semibold text-[#F57C00]">
                  {getSessionMode() === 'firebase'
                    ? 'Live Firebase Auth + RTDB'
                    : 'Preview Sandbox Engine'}
                </span>
              </p>
            </div>

            {getSessionMode() === 'sandbox' && isOwner && (
              <div className="pt-4 border-t border-[#E5E7EB] space-y-2.5">
                <p className="text-xs font-semibold text-[#171717]">Sandbox Data Controls</p>
                <p className="text-xs text-[#737373]">
                  Start from zero balances to enter your real opening register, or restore preview
                  demo data.
                </p>
                <div className="flex flex-col gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={submitting}
                    onClick={() => handleResetWorkspace('clean')}
                  >
                    Start Clean (Zero Balances)
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={submitting}
                    onClick={() => handleResetWorkspace('demo')}
                  >
                    Load Preview Demo Data
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#737373]">
              Public signup is disabled. Manage module permissions here or open the Admin Console to
              provision accounts, billing dates, and max concurrent logins.
            </p>
            {isOwner && (
              <div className="flex items-center gap-2">
                <Button variant="secondary" onClick={() => navigate('/admin')}>
                  <ShieldCheck className="h-4 w-4 text-[#F57C00]" />
                  <span>Admin Provisioning Console</span>
                </Button>
                <Button onClick={() => setAddUserOpen(true)}>
                  <Plus className="h-4 w-4" />
                  <span>Add Staff Account</span>
                </Button>
              </div>
            )}
          </div>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-5">Staff Member</th>
                    <th className="py-3 px-3">Role</th>
                    <th className="py-3 px-3">Max Logins</th>
                    <th className="py-3 px-3">Module Permissions</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {Object.values(state.users).map((u) => (
                    <tr key={u.uid}>
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-[#171717] text-sm">{u.name}</p>
                        <p className="text-[#737373] font-mono">{u.email}</p>
                      </td>
                      <td className="py-3.5 px-3 font-medium text-[#171717]">
                        {ROLE_LABELS[u.role]}
                      </td>
                      <td className="py-3.5 px-3 font-mono text-[#171717] num-cell">
                        {u.maxConcurrentLogins || 2}
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="flex flex-wrap gap-2">
                          {MODULE_KEYS.map((mod) => (
                            <label
                              key={mod}
                              className="inline-flex items-center gap-1 text-[11px] text-[#525252] cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={u.role === 'owner' ? true : Boolean(u.permissions[mod])}
                                disabled={u.role === 'owner' || !isOwner}
                                onChange={(e) =>
                                  handleTogglePermission(u.uid, mod, e.target.checked)
                                }
                                className="accent-[#F57C00]"
                              />
                              <span className="capitalize">{mod}</span>
                            </label>
                          ))}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-semibold">
                        <span
                          className={
                            u.status === 'active' ? 'text-[#16A34A]' : 'text-[#DC2626]'
                          }
                        >
                          {u.status === 'active' ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        {u.role !== 'owner' && isOwner && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => handleToggleUserStatus(u.uid, u.status)}
                          >
                            {u.status === 'active' ? 'Deactivate' : 'Activate'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'opening' && (
        <Card className="p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#171717]">
                Opening Balance &amp; Register Import
              </h2>
              <p className="text-xs text-[#737373] mt-0.5">
                Import opening cash, bank, and spare parts from your handwritten register. Verified
                before posting balanced opening journals.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                downloadCSV(
                  'voltedge-spare-parts-template.csv',
                  [
                    'name',
                    'sku',
                    'category',
                    'brand',
                    'hsnCode',
                    'gstRate',
                    'unit',
                    'purchasePrice',
                    'sellingPrice',
                    'availableQty',
                    'minStock',
                  ],
                  [
                    [
                      'Rear Brake Shoe Kit',
                      'BRK-SHOE-01',
                      'Brakes',
                      'Bosch EV',
                      '87141090',
                      18,
                      'Set',
                      320,
                      520,
                      15,
                      5,
                    ],
                  ]
                )
              }
            >
              <Download className="h-4 w-4" />
              <span>Download CSV Template</span>
            </Button>
          </div>

          <form onSubmit={handleCommitOpening} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <Label htmlFor="op-date">Opening Date</Label>
                <Input
                  id="op-date"
                  type="date"
                  value={openDate}
                  onChange={(e) => setOpenDate(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="op-cash">Opening Cash in Hand (₹)</Label>
                <Input
                  id="op-cash"
                  type="number"
                  min="0"
                  value={openCash}
                  onChange={(e) => setOpenCash(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="op-bank">Opening Bank Balance (₹)</Label>
                <Input
                  id="op-bank"
                  type="number"
                  min="0"
                  value={openBank}
                  onChange={(e) => setOpenBank(e.target.value)}
                />
              </div>
            </div>

            <div>
              <Label htmlFor="op-csv">
                Paste Spare Parts CSV Rows (name,sku,category,brand,hsn,gst,unit,cost,sell,qty,min)
              </Label>
              <textarea
                id="op-csv"
                rows={4}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder="Rear Brake Shoe Kit,BRK-SHOE-01,Brakes,Bosch EV,87141090,18,Set,320,520,15,5"
                className="w-full rounded-lg border border-[#E5E7EB] p-3 text-xs font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F57C00]/30"
              />
              <div className="mt-2">
                <Button type="button" variant="secondary" size="sm" onClick={handleParseSpareCsv}>
                  <Upload className="h-3.5 w-3.5" />
                  <span>Preview &amp; Validate CSV</span>
                </Button>
              </div>
            </div>

            {previewRows.length > 0 && (
              <div className="border border-[#E5E7EB] rounded-lg p-3 bg-[#F8FAFC] text-xs">
                <p className="font-semibold text-[#171717] mb-2">
                  Validated Preview ({previewRows.length} items ready)
                </p>
                <ul className="space-y-1 font-mono text-[11px] text-[#525252]">
                  {previewRows.map((r, i) => (
                    <li key={i}>
                      {r.sku} · {r.name} · Qty {r.availableQty} · Cost ₹{r.purchasePrice}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Button type="submit" disabled={submitting || !isOwner}>
              {submitting ? 'Importing...' : 'Commit Verified Opening Balances'}
            </Button>
          </form>
        </Card>
      )}

      {tab === 'audit' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                  <th className="py-3 px-5">Timestamp</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-5">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2.5 px-5 num-cell text-[#737373] whitespace-nowrap">
                      {formatDateTimeIN(log.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-[#171717] whitespace-nowrap">
                      {log.actorName} ({ROLE_LABELS[log.actorRole]})
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[#525252]">{log.action}</td>
                    <td className="py-2.5 px-5 text-[#525252]">{log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Add Staff User Modal */}
      <DialogModal
        open={addUserOpen}
        onClose={() => setAddUserOpen(false)}
        title="Provision New Staff Account"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleAddStaff} className="space-y-4">
          <div>
            <Label htmlFor="nu-name">Staff Name</Label>
            <Input
              id="nu-name"
              required
              value={newUser.name}
              onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="nu-email">Email</Label>
            <Input
              id="nu-email"
              type="email"
              required
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="nu-pass">Initial Password (min 6 chars)</Label>
            <Input
              id="nu-pass"
              type="password"
              required
              minLength={6}
              value={newUser.password}
              onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="nu-role">Role</Label>
            <Select
              id="nu-role"
              value={newUser.role}
              onChange={(e) =>
                setNewUser({
                  ...newUser,
                  role: e.target.value as Exclude<UserRole, 'owner'>,
                })
              }
            >
              <option value="manager">Manager</option>
              <option value="accountant">Accountant</option>
              <option value="sales_executive">Sales Executive</option>
              <option value="inventory_manager">Inventory Manager</option>
              <option value="cashier">Cashier</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setAddUserOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              Create Staff Account
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
