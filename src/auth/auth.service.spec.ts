import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { UserRecord, UserRepository } from './user.repository';

class InMemoryUserRepository {
  private readonly users = new Map<string, UserRecord>();

  async findByEmail(email: string): Promise<UserRecord | null> {
    return this.users.get(email.toLowerCase()) ?? null;
  }

  async create(email: string, passwordHash: string): Promise<UserRecord> {
    const user: UserRecord = {
      id: `user-${this.users.size + 1}`,
      email: email.toLowerCase(),
      passwordHash,
      createdAt: new Date(),
    };
    this.users.set(user.email, user);
    return user;
  }
}

describe('AuthService', () => {
  let repository: InMemoryUserRepository;
  let service: AuthService;

  beforeEach(() => {
    process.env.JWT_SECRET = 'unit-test-secret';
    process.env.DATABASE_URL = 'postgres://unused';
    repository = new InMemoryUserRepository();
    service = new AuthService(
      repository as unknown as UserRepository,
      new JwtService({ secret: 'unit-test-secret' }),
    );
  });

  it('registers a user and returns a usable token', async () => {
    const result = await service.register('Sam@Example.com', 'correct horse battery');
    expect(result.user.email).toBe('sam@example.com');
    expect(result.tokenType).toBe('Bearer');
    expect(result.accessToken.split('.')).toHaveLength(3);
  });

  it('never stores the raw password', async () => {
    await service.register('sam@example.com', 'correct horse battery');
    const stored = await repository.findByEmail('sam@example.com');
    expect(stored?.passwordHash).not.toBe('correct horse battery');
    expect(await bcrypt.compare('correct horse battery', stored!.passwordHash)).toBe(true);
  });

  it('rejects a duplicate registration', async () => {
    await service.register('sam@example.com', 'correct horse battery');
    await expect(service.register('SAM@example.com', 'another password')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('logs in with the right password and rejects the wrong one', async () => {
    await service.register('sam@example.com', 'correct horse battery');
    await expect(service.login('sam@example.com', 'correct horse battery')).resolves.toMatchObject({
      user: { email: 'sam@example.com' },
    });
    await expect(service.login('sam@example.com', 'wrong password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('gives the same error for an unknown email as for a wrong password', async () => {
    await expect(service.login('nobody@example.com', 'whatever')).rejects.toThrow(
      'Invalid email or password',
    );
  });
});
