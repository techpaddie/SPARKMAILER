import { Router } from 'express';
import * as deliverabilityController from './deliverability.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { licenseValidationMiddleware } from '../../middleware/license.middleware';

const router = Router();
router.use(authMiddleware, licenseValidationMiddleware);
router.get('/summary', deliverabilityController.getSummary);
router.get('/check', deliverabilityController.getDomainCheck);

export default router;
