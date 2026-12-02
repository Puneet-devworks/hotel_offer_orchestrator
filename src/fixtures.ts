import type { SupplierHotel } from './types.js';
export const supplierFixtures: Record<string, SupplierHotel[]> = {
  supplierA: [
    { hotelId: 'a-holtin', name: 'Holtin', price: 6000, city: 'delhi', commissionPct: 10 },
    { hotelId: 'a-radison', name: 'Radison', price: 5900, city: 'delhi', commissionPct: 13 },
    { hotelId: 'a-taj', name: 'Taj', price: 9000, city: 'delhi', commissionPct: 15 },
    { hotelId: 'a-hyatt', name: 'Hyatt', price: 7200, city: 'delhi', commissionPct: 12 },
  ],
  supplierB: [
    { hotelId: 'b-holtin', name: 'Holtin', price: 5340, city: 'delhi', commissionPct: 20 },
    { hotelId: 'b-radison', name: 'Radison', price: 6400, city: 'delhi', commissionPct: 12 },
    { hotelId: 'b-taj', name: 'Taj', price: 8500, city: 'delhi', commissionPct: 18 },
    { hotelId: 'b-marriott', name: 'Marriott', price: 7800, city: 'delhi', commissionPct: 15 },
  ],
};
