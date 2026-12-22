import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { AlertApp, AssistantAlertService } from '../services/assistant-alert.service';
import { AnswerAlertSchema, ListAlertsQuerySchema } from '../validators/vendor-tools.validator';

const alertService = new AssistantAlertService();

/**
 * The app side of assistant alerts. One controller, two mounts: Wi-Vendor (`/api/vendor/…`)
 * reads the `vendor` alerts and the Wi-Mall customer app (`/api/customer/…`) the `customer`
 * ones. The app is fixed by the MOUNT, never by the request, and the account always comes from
 * the session — a caller can only ever see and answer their own alerts in their own app.
 */
export function assistantAlertController(app: AlertApp) {
    const userOf = (req: Request): string => String(req.auth!.user._id);

    return {
        /** GET …/assistant/alerts?status=open|all&limit=20 */
        list: asyncHandler(async (req: Request, res: Response) => {
            const q = ListAlertsQuerySchema.parse(req.query);
            const data = await alertService.list(userOf(req), app, q.status, q.limit);
            res.json({ success: true, data });
        }),

        /** GET …/assistant/alerts/:id — marks it read. */
        get: asyncHandler(async (req: Request, res: Response) => {
            const data = await alertService.get(userOf(req), app, String(req.params.id));
            res.json({ success: true, data });
        }),

        /** POST …/assistant/alerts/:id/answer  { button, text? } */
        answer: asyncHandler(async (req: Request, res: Response) => {
            const body = AnswerAlertSchema.parse(req.body);
            const data = await alertService.answer(userOf(req), app, String(req.params.id), body.button, body.text);
            res.json({ success: true, data });
        }),
    };
}
