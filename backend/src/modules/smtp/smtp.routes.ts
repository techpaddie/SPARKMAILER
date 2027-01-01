import { Router } from 'express';
import * as smtpController from './smtp.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { licenseValidationMiddleware } from '../../middleware/license.middleware';

const router = Router();

router.use(authMiddleware, licenseValidationMiddleware);

router.post('/test-stream', smtpController.testStream);
router.patch('/limit-mode', smtpController.updateLimitMode);
router.get('/', smtpController.list);
router.get('/:id', smtpController.getOne);
router.post('/', smtpController.create);
router.post('/:id/reactivate', smtpController.reactivate);
router.post('/:id/deactivate', smtpController.deactivate);
router.patch('/:id', smtpController.update);
router.delete('/:id', smtpController.remove);

export default router;
