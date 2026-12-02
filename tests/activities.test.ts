import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSupplierHotels } from '../src/activities.js';
import { supplierFixtures } from '../src/fixtures.js';
const fetchActivity = vi.hoisted(() => vi.fn());
vi.mock('@temporalio/workflow', () => ({ proxyActivities: () => ({ fetchSupplierHotels: fetchActivity }) }));
import { hotelSearch } from '../src/workflows.js';

describe('supplier HTTP activities and workflow aggregation', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); delete process.env.SUPPLIER_BASE_URL; });
  it('calls the two real HTTP endpoint paths from activities', async () => {
    process.env.SUPPLIER_BASE_URL = 'http://localhost:8080';
    const http = vi.fn().mockResolvedValue(new Response(JSON.stringify(supplierFixtures.supplierA)));
    vi.stubGlobal('fetch', http);
    await fetchSupplierHotels('Supplier A', { city: 'delhi' });
    http.mockResolvedValue(new Response(JSON.stringify(supplierFixtures.supplierB)));
    await fetchSupplierHotels('Supplier B', { city: 'delhi' });
    expect(String(http.mock.calls[0][0])).toBe('http://localhost:8080/supplierA/hotels?city=delhi');
    expect(String(http.mock.calls[1][0])).toBe('http://localhost:8080/supplierB/hotels?city=delhi');
  });
  it('schedules both activities before either resolves and keeps the cheapest complete offers', async () => {
    const resolvers: Array<(value: typeof supplierFixtures.supplierA) => void> = [];
    fetchActivity.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    const pending = hotelSearch({ city: 'delhi' });
    expect(fetchActivity).toHaveBeenCalledTimes(2);
    resolvers[0](supplierFixtures.supplierA);
    resolvers[1](supplierFixtures.supplierB);
    const result = await pending;
    expect(result.offers).toHaveLength(5);
    expect(result.offers.find((hotel) => hotel.name === 'Holtin')).toEqual({ name: 'Holtin', price: 5340, supplier: 'Supplier B', commissionPct: 20 });
    expect(result.offers.find((hotel) => hotel.name === 'Radison')).toEqual({ name: 'Radison', price: 5900, supplier: 'Supplier A', commissionPct: 13 });
    expect(result.partial).toBe(false);
  });
  it('deduplicates normalized names and retains metadata during a supplier failure', async () => {
    fetchActivity.mockResolvedValueOnce([{ ...supplierFixtures.supplierA[0], name: ' HOLTIN ' }, { ...supplierFixtures.supplierA[0], price: 5000 }]).mockRejectedValueOnce(new Error('down'));
    const result = await hotelSearch({ city: 'delhi' });
    expect(result.offers).toHaveLength(1);
    expect(result.offers[0].price).toBe(5000);
    expect(result.failedSuppliers).toEqual(['Supplier B']);
    expect(result.partial).toBe(true);
  });
});
