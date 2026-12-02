export interface SearchRequest { city: string; simulateSupplierDown?: string; }
export interface Offer { name: string; price: number; supplier: string; commissionPct: number; }
export interface SupplierHotel { hotelId: string; name: string; price: number; city: string; commissionPct: number; }
export interface SearchResult { offers: Offer[]; partial: boolean; failedSuppliers: string[]; }
export interface SearchResponse extends SearchResult { cache: 'hit' | 'miss'; }
