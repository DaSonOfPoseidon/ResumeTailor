import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

// Marks a controller or handler that the AccessGuard lets through without a token
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
