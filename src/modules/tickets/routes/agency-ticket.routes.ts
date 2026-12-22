import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TicketController } from '../controllers/ticket.controller';
import { TicketNoteController } from '../controllers/ticket-note.controller';
import { TicketAttachmentController } from '../controllers/ticket-attachment.controller';
import { TicketReferenceController } from '../controllers/ticket-reference.controller';
import { staffTicketParam } from '../services/ticket-team-access.service';

/**
 * Agency Ticket Routes
 * 
 * Path: /api/agency/tickets
 */

const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));

// TEAM-ACCOUNTS-PLAN WP-9: a STAFF session reaches a ticket when the agency is a party to it
// and (for a product ticket) it is inside the member's depots — else the existing 404. Owner
// sessions: a no-op.
router.param('id', staffTicketParam);
router.param('ticketId', staffTicketParam);

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `tickets.manage` everywhere; the reference lookups
// list the orders the agency delivers (`shipments.read`) and the products it holds
// (`inventory.manage`, the only product-facing agency key).
// Ticket Management
router.post('/', requirePermission('tickets.manage'), TicketController.createTicket);
router.get('/', requirePermission('tickets.manage'), TicketController.listTickets);

// Reference lookups for the ticket-creation form (declared before `/:id`).
router.get('/reference/orders', requirePermission('shipments.read'), TicketReferenceController.listOrders);
router.get('/reference/products', requirePermission('inventory.manage'), TicketReferenceController.listProducts);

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
