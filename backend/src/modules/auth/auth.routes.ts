import { Router } from 'express';
import * as authController from './auth.controller';
import { authMiddleware } from '../../middleware/auth.middleware';
import { authIdentityLimiter, authIpLimiter, refreshLimiter } from '../../middleware/rate-limit';

const router = Router();

router.post('/activate', authIpLimiter, authIdentityLimiter, authController.activate);
router.post('/login', authIpLimiter, authIdentityLimiter, authController.login);
router.post('/admin/login', authIpLimiter, authIdentityLimiter, authController.adminLogin);
router.post('/refresh', refreshLimiter, authController.refresh);
router.post('/sso', authMiddleware, authController.issueSso);
router.post('/sso/verify', authController.verifySso);
router.post('/logout', authController.logout);

router.get('/me', authMiddleware, authController.me);
router.patch('/me', authMiddleware, authController.updateMe);

export default router;
