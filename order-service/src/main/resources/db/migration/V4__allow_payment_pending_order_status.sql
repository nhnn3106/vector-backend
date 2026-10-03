-- Expand the legacy Hibernate-generated status allow-list without changing
-- any existing row or lifecycle meaning. Other constraints remain untouched.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
    'PAYMENT_PENDING', 'CREATED', 'PARTIALLY_ASSIGNED', 'ASSIGNED', 'PICKING_UP',
    'PARTIALLY_PICKED_UP', 'PICKED_UP', 'PARTIALLY_IN_TRANSIT', 'IN_TRANSIT',
    'PARTIALLY_DELIVERED', 'DELIVERED', 'DELAYED', 'RETURNING', 'RETURNED', 'CANCELED'
));
