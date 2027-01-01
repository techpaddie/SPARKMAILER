import { Router } from 'express';
import * as billingController from './billing.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { authIdentityLimiter, authIpLimiter } from '../../middleware/rate-limit';

const router = Router();

router.get('/methods', billingController.listMethods);
router.post('/checkout', authIpLimiter, authIdentityLimiter, billingController.checkout);
router.get('/invoices/pending', authMiddleware, billingController.getPending);
router.get('/invoices/:id', authMiddleware, billingController.getInvoice);
router.post('/invoices/:id/submit', authMiddleware, billingController.submitTx);

export default router;
