import { IOrderItem } from '../order.model';

/**
 * Where an ORDER line's price came from — the order-side twin of the cart's `priceSource`
 * (REPEAT-PURCHASE-PRICE-PLAN D-6). Read by the vendor order view so the dashboard can label a
 * line; pure, so `test:repeat-price` covers it without a database.
 *
 *   `negotiated` — haggled and backed by a consumed lock (`negotiated_unit_price` set);
 *   `repeat`     — the customer's previous price (`repeat_of_order_id` set): "Returning-customer
 *                  price" / « Prix client fidèle » on the dashboard;
 *   `listed`     — everything else, including an un-haggled sale of a bargainable variant at its
 *                  ask (which still pays the bargain fee — the label is not a money rule).
 *
 * Checkout never writes both markers on one line, so the order of the two tests is immaterial.
 */
export type OrderLinePriceSource = 'listed' | 'negotiated' | 'repeat';

export function orderLinePriceSourceOf(
    item: Pick<IOrderItem, 'negotiated_unit_price' | 'repeat_of_order_id'>,
): OrderLinePriceSource {
    if (item.negotiated_unit_price != null) return 'negotiated';
    if (item.repeat_of_order_id) return 'repeat';
    return 'listed';
}
