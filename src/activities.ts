import { z } from 'zod';
import type { SearchRequest, SupplierHotel } from './types.js';
const hotelsSchema = z.array(z.object({
  hotelId: z.string().min(1), name: z.string().trim().min(1),
  price: z.number().finite().nonnegative(), city: z.string().min(1),
  commissionPct: z.number().min(0).max(100),
}));
export async function fetchSupplierHotels(supplier: 'Supplier A' | 'Supplier B', request: SearchRequest): Promise<SupplierHotel[]> {
  const baseUrl = process.env.SUPPLIER_BASE_URL;
  if (!baseUrl) throw new Error('SUPPLIER_BASE_URL is required');
  const url = new URL(supplier === 'Supplier A' ? '/supplierA/hotels' : '/supplierB/hotels', baseUrl);
  url.searchParams.set('city', request.city);
  if (request.simulateSupplierDown) url.searchParams.set('simulateSupplierDown', request.simulateSupplierDown);
  const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error('Supplier request failed');
  return hotelsSchema.parse(await response.json());
}
