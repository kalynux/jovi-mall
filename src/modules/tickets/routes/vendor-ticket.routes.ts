import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TicketController } from '../controllers/ticket.controller';
import { TicketNoteController } from '../controllers/ticket-note.controller';
import { TicketAttachmentController } from '../controllers/ticket-attachment.controller';
import { TicketReferenceController } from '../controllers/ticket-reference.controller';
import { staffTicketParam } from '../services/ticket-team-access.service';

/**
 * Vendor Ticket Routes
 * 
 * Path: /api/vendor/tickets
 */

const router = Router();

router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): BOTH — providers need support too (lead reports, L-31); the order/product reference lookups below are seller-only per route.
router.use(requireVendorKind('both'));

// TEAM-ACCOUNTS-PLAN WP-9: a STAFF session reaches a ticket when the business is a party to it
// and it is inside the member's locations — else the existing 404. Owner sessions: a no-op.
router.param('id', staffTicketParam);
router.param('ticketId', staffTicketParam);

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `tickets.manage` everywhere; the two reference
// lookups list the business's orders / products, so they need the read key of that family.
// Ticket Management
router.post('/', requirePermission('tickets.manage'), TicketController.createTicket);
router.get('/', requirePermission('tickets.manage'), TicketController.listTickets);

// Reference lookups for the ticket-creation form (declared before `/:id`).
// Seller-only: a provider has no orders or products to reference (L-2). Their tickets about a
// lead are opened from the lead itself (`POST /vendor/leads/:leadId/report`).
router.get('/reference/orders', requireVendorKind('seller'), requirePermission('orders.read'), TicketReferenceController.listOrders);
router.get('/reference/products', requireVendorKind('seller'), requirePermission('catalog.read'), TicketReferenceController.listProducts);

router.get('/:id', requirePermission('tickets.manage'), TicketController.getTicketDetails);
router.patch('/:id', requirePermission('tickets.manage'), TicketController.updateTicket);
router.patch('/:id/status', requirePermission('tickets.manage'), TicketController.updateStatus);
router.patch('/:id/assign', requirePermission('tickets.manage'), TicketController.assignTicket);
router.patch('/:id/priority', requirePermission('tickets.manage'), TicketController.updatePriority);
router.post('/:id/close', requirePermission('tickets.manage'), TicketController.closeTicket);

// Notes
router.post('/:ticketId/notes', requirePermission('tickets.manage'), TicketNoteController.createNote);
router.get('/:ticketId/notes', requirePermission('tickets.manage'), TicketNoteController.listNotes);

// Attachments
router.post('/:ticketId/attachments', requirePermission('tickets.manage'), TicketAttachmentController.attachFile);
router.get('/:ticketId/attachments', requirePermission('tickets.manage'), TicketAttachmentController.listAttachments);

export default router;
