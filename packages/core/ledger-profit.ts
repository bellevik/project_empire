export const defaultSubscriptionSekMinor = '90000';

export const realizedProfitCategories =
  "'revenue', 'refund', 'fee', 'direct_cost', 'shared_infrastructure', 'api_spend', 'realized_investment_pl', 'gambling_pl'";

export function subscriptionCharge(bookedDelta: string | null, configured: string) {
  return bookedDelta === null ? BigInt(configured) : -BigInt(bookedDelta);
}
