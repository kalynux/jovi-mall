import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { AssistantAlertService } from '../services/assistant-alert.service';
import { VendorToolsShopService } from '../services/vendor-tools-shop.service';
import {
    CloseAlertsSchema,
    NotifyAlertSchema,
    ProductDetailsRequestSchema,
    ProductsRequestSchema,
} from '../validators/vendor-tools.validator';

const alertService = new AssistantAlertService();
const shopService = new VendorToolsShopService();

/**
 * The surface Vendor Tools' n8n workflows call. Authenticated by `VENDOR_TOOLS_SERVICE_TOKEN`.
 *
 * ⚠ **"No such account" is an ANSWER here, not an error** (200 with a `status`), the same
 * choice the bot surface makes: the Notify worker must tell the vendor to install the app,
 * and a 404 would read to n8n as a broken call to retry.
 */
export class InternalVendorToolsController {
    /** POST /api/internal/vendor-tools/alerts — deliver one alert (idempotent on `id`). */
    static deliverAlert = asyncHandler(async (req: Request, res: Response) => {
        const input = NotifyAlertSchema.parse(req.body);
        const data = await alertService.deliver(input);
        res.json({ success: true, data });
    });

    /** POST /api/internal/vendor-tools/alerts/close — these alerts are over on Vendor Tools' side. */
    static closeAlerts = asyncHandler(async (req: Request, res: Response) => {
        const { ids, reason } = CloseAlertsSchema.parse(req.body);
        const closed = await alertService.close(ids, reason);
        res.json({ success: true, data: { closed } });
    });

    /** POST /api/internal/vendor-tools/products — the vendor's store, by WhatsApp number. */
    static products = asyncHandler(async (req: Request, res: Response) => {
        const { phone } = ProductsRequestSchema.parse(req.body);
        const data = await shopService.forPhone(phone);
        res.json({ success: true, data });
    });

    /** POST /api/internal/vendor-tools/products/details — a few of that vendor's products, in full. */
    static productDetails = asyncHandler(async (req: Request, res: Response) => {
        const { phone, refs } = ProductDetailsRequestSchema.parse(req.body);
        const data = await shopService.detailsForPhone(phone, refs);
        res.json({ success: true, data });
    });
}
