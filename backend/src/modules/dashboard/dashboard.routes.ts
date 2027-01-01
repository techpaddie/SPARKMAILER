import { Router } from 'express';
import * as dashboardController from './dashboard.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { licenseValidationMiddleware } from '../../middleware/license.middleware';

const router = Router();

router.use(authMiddleware, licenseValidationMiddleware);

router.get('/stats', dashboardController.getStats);
router.get('/tracking', dashboardController.getTracking);

export default router;
