import { proxyActivities } from '@temporalio/workflow';
import type * as activities from './activities.js';
import type { SearchRequest, SearchResult } from './types.js';
const { fetchSupplierHotels } = proxyActivities<typeof activities>({
  startToCloseTimeout: '15 seconds', retry: { maximumAttempts: 2 },
});
export async function hotelSearch(request: SearchRequest): Promise<SearchResult> {
  const suppliers = ['Supplier A', 'Supplier B'] as const;
  const results = await Promise.allSettled(suppliers.map((supplier) => fetchSupplierHotels(supplier, request)));
  const cheapest = new Map<string, SearchResult['offers'][number]>();
  const failedSuppliers: string[] = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') { failedSuppliers.push(suppliers[index]); return; }
    for (const hotel of result.value) {
      const key = hotel.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      const existing = cheapest.get(key);
      if (!existing || hotel.price < existing.price) {
        cheapest.set(key, { name: hotel.name, price: hotel.price, supplier: suppliers[index], commissionPct: hotel.commissionPct });
      }
    }
  });
  return { offers: [...cheapest.values()], partial: failedSuppliers.length > 0, failedSuppliers };
}
