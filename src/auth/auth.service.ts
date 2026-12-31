import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { loadConfig } from '../config/config';
import { UserRepository } from './user.repository';

const BCRYPT_ROUNDS = 10;

export interface AuthResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: { id: string; email: string };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly jwt: JwtService,
  ) {}

  async register(email: string, password: string): Promise<AuthResult> {
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new ConflictException('An account with that email already exists');
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    try {
      const user = await this.users.create(email, passwordHash);
      return this.issueToken(user.id, user.email);
    } catch (error) {
      // The unique index is the real guard against two simultaneous registrations.
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('An account with that email already exists');
      }
      throw error;
    }
  }

  async login(email: string, password: string): Promise<AuthResult> {
    const user = await this.users.findByEmail(email);
    const hash = user?.passwordHash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
    const passwordMatches = await bcrypt.compare(password, hash);

    if (!user || !passwordMatches) {
      // Same message either way so the endpoint cannot be used to discover registered emails.
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.issueToken(user.id, user.email);
  }

  private issueToken(userId: string, email: string): AuthResult {
    const config = loadConfig();
    const accessToken = this.jwt.sign({ sub: userId, email }, {
      secret: config.jwtSecret,
      expiresIn: config.jwtExpiresInSeconds,
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: config.jwtExpiresInSeconds,
      user: { id: userId, email },
    };
  }
}
