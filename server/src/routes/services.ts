import { Router } from 'express';
import { z } from 'zod';
import { formatINR, round2 } from '@pbms/shared';
import { db, COL } from '../firebase';
import { requirePerm } from '../middleware/auth';
import { can } from '../lib/context';
import { badRequest, conflict, notFound } from '../lib/errors';
import { allocIds } from '../lib/ids';
import { writeAudit, diff, describeChanges } from '../lib/audit';
import { fetchAll, fetchDoc, listResponse, nowIso, type Doc } from '../lib/list';
import { listQuery, zMoney, zOptionalText, zRequiredText } from '../lib/validation';
import { toCsv } from '../reports/exporters';
import type { ReportData } from '../reports/types';

export const servicesRouter = Router();

const serviceInput = z.object({
  name: zRequiredText('Service name', 150),
  category: zRequiredText('Category', 80),
  description: zOptionalText(1000),
  basePrice: zMoney.optional().default(0),
  taxPercent: z.coerce.number().min(0).max(100).default(0),
  pricingEnabled: z.boolean().optional().default(true),
  status: z.enum(['Active', 'Inactive']).default('Active'),
});

async function reuseExistingCategory(category: string): Promise<string> {
  const normalized = category.toLocaleLowerCase();
  const services = await fetchAll(COL.services);
  const existing = services
    .map((service) => String(service.category ?? '').trim())
    .filter((name) => name && name.toLocaleLowerCase() === normalized)
    .sort((a, b) => a.localeCompare(b))[0];
  return existing ?? category;
}

servicesRouter.get('/', async (req, res) => {
  const q = listQuery.parse({ pageSize: 500, ...req.query });
  const { category, status } = z.object({ category: z.string().optional(), status: z.string().optional() }).parse(req.query);
  let services = await fetchAll(COL.services);
  services = services.filter((s) => (!category || s.category === category) && (!status || s.status === status));

  if (can(req.ctx, 'finance.view_all')) {
    const orders = await fetchAll(COL.orders, { dateField: 'orderDate', from: q.from, to: q.to });
    const perf = new Map<string, { orders: number; quantity: number; revenue: number; collected: number }>();
    for (const o of orders) {
      if (o.deleted || o.status === 'Cancelled') continue;
      for (const it of o.items ?? []) {
        if (!it.serviceId) continue;
        const p = perf.get(it.serviceId) ?? { orders: 0, quantity: 0, revenue: 0, collected: 0 };
        p.orders += 1;
        p.quantity += it.quantity;
        p.revenue = round2(p.revenue + it.amount);
        p.collected = round2(p.collected + (o.totalAmount > 0 ? (it.amount / o.totalAmount) * o.paidAmount : 0));
        perf.set(it.serviceId, p);
      }
    }
    services = services.map((s) => ({ ...s, performance: perf.get(s.id) ?? { orders: 0, quantity: 0, revenue: 0, collected: 0 } }));
  }
  res.json(listResponse(services, q, ['serviceNo', 'name', 'category', 'description'], 'category', {}));
});

servicesRouter.get('/export', requirePerm('services.manage'), async (req, res) => {
  const services = await fetchAll(COL.services);
  const report: ReportData = {
    key: 'services-catalogue',
    title: 'Services & Publications Catalogue',
    subtitle: `${services.length} catalogue entries`,
    period: { from: '', to: '' },
    generatedAt: nowIso(),
    generatedBy: req.ctx.user.name,
    summary: [],
    columns: [
      { key: 'serviceNo', label: 'Service No' },
      { key: 'name', label: 'Service Name' },
      { key: 'category', label: 'Category' },
      { key: 'description', label: 'Description' },
      { key: 'pricingEnabled', label: 'Pricing Enabled' },
      { key: 'basePrice', label: 'Default Price', kind: 'money' },
      { key: 'taxPercent', label: 'Tax %', kind: 'percent' },
      { key: 'status', label: 'Status' },
      { key: 'createdAt', label: 'Created At' },
    ],
    rows: services.map((service) => ({
      serviceNo: service.serviceNo,
      name: service.name,
      category: service.category,
      description: service.description,
      pricingEnabled: service.pricingEnabled === false ? 'No' : 'Yes',
      basePrice: service.basePrice ?? 0,
      taxPercent: service.taxPercent ?? 0,
      status: service.status,
      createdAt: service.createdAt,
    })),
  };
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="services_catalogue.csv"');
  res.send(toCsv(report));
});

servicesRouter.post('/', requirePerm('services.manage'), async (req, res) => {
  const input = serviceInput.parse(req.body);
  input.category = await reuseExistingCategory(input.category);
  const ctx = req.ctx;
  const ref = db.collection(COL.services).doc();
  const service = await db.runTransaction(async (tx) => {
    const dup = await tx.get(db.collection(COL.services).where('nameLower', '==', input.name.toLowerCase()).limit(1));
    if (!dup.empty) throw conflict('A service with this name already exists.');
    const ids = await allocIds(tx, { service: 1 });
    const now = nowIso();
    const s = { id: ref.id, serviceNo: ids.next('service'), ...input, nameLower: input.name.toLowerCase(), createdAt: now, createdBy: ctx.user.uid, updatedAt: now };
    ids.commit();
    tx.set(ref, s);
    writeAudit(tx, ctx, {
      action: 'create',
      module: 'services',
      recordId: s.id,
      recordLabel: s.serviceNo,
      message: `${ctx.user.name} created service ${s.name} (${s.category}) at ${formatINR(s.basePrice)}.`,
      newValue: s,
    });
    return s;
  });
  res.status(201).json(service);
});

servicesRouter.put('/:id', requirePerm('services.manage'), async (req, res) => {
  const input = serviceInput.parse(req.body);
  input.category = await reuseExistingCategory(input.category);
  const ctx = req.ctx;
  const result = await db.runTransaction(async (tx) => {
    const ref = db.collection(COL.services).doc(String(req.params.id));
    const snap = await tx.get(ref);
    if (!snap.exists) throw notFound('Service');
    const before = snap.data() as Doc;
    if (input.name.toLowerCase() !== before.nameLower) {
      const dup = await tx.get(db.collection(COL.services).where('nameLower', '==', input.name.toLowerCase()).limit(1));
      if (!dup.empty) throw conflict('A service with this name already exists.');
    }
    const after = { ...before, ...input, nameLower: input.name.toLowerCase(), updatedAt: nowIso(), updatedBy: ctx.user.uid };
    const d = diff(before, after, Object.keys(serviceInput.shape));
    if (!d.changed.length) return before;
    tx.set(ref, after);
    writeAudit(tx, ctx, {
      action: d.changed.includes('basePrice') ? 'price_change' : 'update',
      module: 'services',
      recordId: ref.id,
      recordLabel: before.serviceNo,
      message: `${ctx.user.name} updated service ${before.name}: ${describeChanges(d.changed, d.oldValue, d.newValue)}.`,
      oldValue: d.oldValue,
      newValue: d.newValue,
    });
    return after;
  });
  res.json(result);
});

servicesRouter.delete('/:id', requirePerm('services.manage'), async (req, res) => {
  const serviceId = String(req.params.id);
  const service = await fetchDoc(COL.services, serviceId);
  if (!service) throw notFound('Service');

  const orders = await fetchAll(COL.orders);
  const usage = orders.reduce(
    (count, order) => count + (order.items ?? []).filter((item: Doc) => item.serviceId === serviceId).length,
    0,
  );
  if (usage) throw badRequest(`This service is used by ${usage} order line${usage === 1 ? '' : 's'} and cannot be deleted. Deactivate it instead.`);

  const ctx = req.ctx;
  await db.runTransaction(async (tx) => {
    const ref = db.collection(COL.services).doc(serviceId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw notFound('Service');
    tx.delete(ref);
    writeAudit(tx, ctx, {
      action: 'delete',
      module: 'services',
      recordId: serviceId,
      recordLabel: service.serviceNo,
      message: `${ctx.user.name} deleted unused service ${service.name} (${service.serviceNo}).`,
      oldValue: service,
      newValue: { deleted: true },
    });
  });
  res.json({ ok: true });
});
