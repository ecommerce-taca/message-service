import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { DomainException } from '../errors/domain.exception';

export interface ActorContext {
  userId: string;
  roles: string[];
  permissions: string[];
  shopScope: string[];
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const val = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0]?.trim();
  return val?.trim();
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseActorFromHeaders(
  headers: Record<string, string | string[] | undefined>,
): ActorContext | null {
  const userId = readHeader(headers, 'x-user-id');
  if (!userId) return null;

  return {
    userId,
    roles: splitCsv(readHeader(headers, 'x-user-roles')),
    permissions: splitCsv(readHeader(headers, 'x-user-permissions')),
    shopScope: splitCsv(readHeader(headers, 'x-user-shop-scope')),
  };
}

export interface RequestWithActor extends Request {
  actor?: ActorContext;
}

@Injectable()
export class RequireActorGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RequestWithActor>();
    const actor = parseActorFromHeaders(req.headers);
    if (!actor) {
      throw DomainException.unauthenticated('Missing authenticated actor context');
    }
    req.actor = actor;
    return true;
  }
}

export const Actor = createParamDecorator((_data: unknown, ctx: ExecutionContext): ActorContext => {
  const req = ctx.switchToHttp().getRequest<RequestWithActor>();
  const actor = req.actor ?? parseActorFromHeaders(req.headers);
  if (!actor) {
    throw DomainException.unauthenticated('Missing authenticated actor context');
  }
  return actor;
});
