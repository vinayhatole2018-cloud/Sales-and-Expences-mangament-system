import { useEffect, useState } from 'react';
import { FileDown, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useAction, useList, useListState, useServiceCategories } from '../lib/hooks';
import { dateTime, money } from '../lib/format';
import { Badge, Button, Card, Checkbox, Field, Input, Modal, MoneyInput, PageHeader, Select, Textarea, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { DateRangeFilter, FilterBar, FilterSelect, SearchBox } from '../components/Filters';

const EMPTY = { name: '', category: 'Research Paper', description: '', basePrice: '', taxPercent: '0', pricingEnabled: true, status: 'Active' };

function ServiceModal({ open, onClose, onCreated, service, categories }: { open: boolean; onClose: () => void; onCreated: () => void; service?: any; categories: string[] }) {
  const [f, setF] = useState(EMPTY);
  useEffect(() => {
    if (open) setF(service ? { ...service, basePrice: String(service.basePrice ?? 0), taxPercent: String(service.taxPercent ?? 0), pricingEnabled: service.pricingEnabled !== false } : EMPTY);
  }, [open, service]);
  const save = useAction(
    () => (service ? api.put(`/services/${service.id}`, { ...f, basePrice: Number(f.basePrice), taxPercent: Number(f.taxPercent) }) : api.post('/services', { ...f, basePrice: Number(f.basePrice), taxPercent: Number(f.taxPercent) })),
    service ? 'Service updated.' : 'Service created.',
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={service ? `Edit ${service.name}` : 'New service'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            loading={save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () => {
                  if (!service) onCreated();
                  onClose();
                },
              })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Service name" required className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Category" required hint="Choose an existing category or enter a new one.">
          <Input list="service-categories" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />
          <datalist id="service-categories">
            {categories.map((category) => <option key={category} value={category} />)}
          </datalist>
        </Field>
        <Field label="Pricing" className="sm:col-span-2">
          <Checkbox label="Use and store a price for this service" checked={f.pricingEnabled} onChange={(pricingEnabled) => setF({ ...f, pricingEnabled })} />
        </Field>
        {f.pricingEnabled && (
          <>
            <Field label="Default price" hint="Optional, loaded when this service is chosen."><MoneyInput value={f.basePrice} onChange={(v) => setF({ ...f, basePrice: v })} /></Field>
            <Field label="Tax %" hint="Only used when GST is enabled."><Input inputMode="decimal" value={f.taxPercent} onChange={(e) => setF({ ...f, taxPercent: e.target.value })} /></Field>
          </>
        )}
        <Field label="Status">
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option>Active</option>
            <option>Inactive</option>
          </Select>
        </Field>
        <Field label="Description" className="sm:col-span-2"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export default function Services() {
  const { can } = useAuth();
  const canManage = can('services.manage');
  const confirm = useConfirm();
  const { params, set } = useListState({ pageSize: '500', sort: 'category', dir: 'asc' });
  const { data, isLoading } = useList('services', '/services', params);
  const categories = useServiceCategories();
  const [modal, setModal] = useState<{ open: boolean; service?: any }>({ open: false });
  const toggle = useAction((s: any) => api.put(`/services/${s.id}`, { ...s, status: s.status === 'Active' ? 'Inactive' : 'Active' }), (s: any) => `${s.name} is now ${s.status.toLowerCase()}.`);
  const del = useAction((service: any) => api.del(`/services/${service.id}`), 'Service deleted.');
  const exportCsv = useAction(() => api.download('/services/export'), 'Catalogue CSV downloaded.');

  return (
    <>
      <PageHeader
        title="Services & publications"
        subtitle={canManage ? 'Manage the catalogue, pricing, and performance.' : 'Browse available services and categories.'}
        actions={
          <>
            {canManage && <Button variant="secondary" icon={<FileDown className="size-4" />} loading={exportCsv.isPending} onClick={() => exportCsv.mutate()}>Export CSV</Button>}
            {canManage && <Button icon={<Plus className="size-4" />} onClick={() => setModal({ open: true })}>Add New Service</Button>}
          </>
        }
      />
      <Card bodyClass="p-3">
        <FilterBar>
          <SearchBox value={params.search ?? ''} onChange={(v) => set({ search: v })} />
          <FilterSelect label="Category" value={params.category ?? ''} onChange={(v) => set({ category: v })} options={categories} />
          <FilterSelect label="Status" value={params.status ?? ''} onChange={(v) => set({ status: v })} options={['Active', 'Inactive']} />
          <DateRangeFilter from={params.from ?? ''} to={params.to ?? ''} onChange={(r) => set(r)} />
        </FilterBar>
        <DataTable
          rows={data?.items}
          loading={isLoading}
          sort={params.sort}
          dir={params.dir as any}
          onSort={(sort, dir) => set({ sort, dir })}
          columns={[
            { key: 'name', header: 'Service', primary: true, sortable: true, cell: (r) => <div><p className="font-medium text-slate-900">{r.name}</p><p className="text-xs text-slate-500">{r.serviceNo} • {r.description}</p></div> },
            { key: 'category', header: 'Category', sortable: true },
            { key: 'basePrice', header: 'Default price', align: 'right', sortable: true, cell: (r) => r.pricingEnabled === false ? <span className="text-slate-500">Not needed</span> : money(r.basePrice) },
            ...(can('finance.view_all') ? [
              { key: 'orders', header: 'Orders', align: 'right' as const, cell: (r: any) => r.performance?.orders ?? 0 },
              { key: 'revenue', header: 'Revenue', align: 'right' as const, cell: (r: any) => money(r.performance?.revenue) },
              { key: 'collected', header: 'Collected', align: 'right' as const, hideOnMobile: true, cell: (r: any) => money(r.performance?.collected) },
            ] : []),
            { key: 'createdAt', header: 'Created', hideOnMobile: true, cell: (r) => dateTime(r.createdAt) },
            { key: 'status', header: 'Status', cell: (r) => canManage ? <button onClick={() => toggle.mutate(r)} title="Click to toggle"><Badge>{r.status}</Badge></button> : <Badge>{r.status}</Badge> },
            ...(canManage ? [{ key: 'actions', header: '', align: 'right' as const, cell: (r: any) => (
              <div className="flex justify-end gap-1">
                <button className="rounded p-1.5 text-slate-500 hover:bg-slate-100" onClick={() => setModal({ open: true, service: r })} aria-label="Edit"><Pencil className="size-4" /></button>
                <button
                  className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"
                  onClick={async () => {
                    if (await confirm({ title: `Delete ${r.name}?`, message: 'Services already used by an order cannot be deleted. You can deactivate those services instead.', danger: true, confirmLabel: 'Delete' })) del.mutate(r);
                  }}
                  aria-label="Delete"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            ) }] : []),
          ]}
        />
      </Card>
      <ServiceModal
        open={modal.open}
        service={modal.service}
        categories={categories}
        onCreated={() => set({ category: '', status: '', search: '', from: '', to: '' })}
        onClose={() => setModal({ open: false })}
      />
    </>
  );
}
